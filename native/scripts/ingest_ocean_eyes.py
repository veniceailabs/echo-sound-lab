from __future__ import annotations

import glob
import os
import shutil
import sys
import zipfile
from pathlib import Path
from typing import Iterable, Optional


DOWNLOADS_DIR = Path.home() / "Downloads"
FIXTURE_DIR = Path("/Users/DRA/apps/echo-sound-lab-core/tests/fixtures/benchmarks/ocean_eyes")
STEMS_DIR = FIXTURE_DIR / "stems"
MASTER_PATH = FIXTURE_DIR / "golden_master.wav"
AUDIO_EXTENSIONS = {".wav", ".aiff", ".aif", ".mp3", ".m4a", ".flac", ".aac", ".mov"}
MASTER_KEYWORDS = ("master", "original", "reference", "mix")


def _find_zip() -> Path:
    patterns = [
        str(DOWNLOADS_DIR / "*.zip"),
        str(DOWNLOADS_DIR / "*.ZIP"),
    ]
    candidates: list[Path] = []
    for pattern in patterns:
        candidates.extend(Path(path) for path in glob.glob(pattern))

    filtered = [
        candidate
        for candidate in candidates
        if "ocean" in candidate.name.lower() and "eyes" in candidate.name.lower()
    ]
    if not filtered:
        raise FileNotFoundError(f"No ocean eyes zip found in {DOWNLOADS_DIR}")
    return sorted(filtered, key=lambda item: item.stat().st_mtime, reverse=True)[0]


def _is_audio(path: Path) -> bool:
    return path.suffix.lower() in AUDIO_EXTENSIONS


def _safe_extract(zip_path: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        for member in archive.infolist():
            member_path = Path(member.filename)
            if member_path.is_absolute() or ".." in member_path.parts:
                raise ValueError(f"Unsafe zip member rejected: {member.filename}")
        archive.extractall(destination)


def _cleanup_noise(root: Path) -> None:
    for ds_store in root.rglob(".DS_Store"):
        ds_store.unlink(missing_ok=True)
    for macosx in root.rglob("__MACOSX"):
        if macosx.is_dir():
            shutil.rmtree(macosx, ignore_errors=True)
    for path in sorted(root.rglob("*"), reverse=True):
        if path.is_dir() and not any(path.iterdir()):
            path.rmdir()


def _relocate_audio_files(root: Path) -> list[Path]:
    audio_files: list[Path] = []
    for path in root.rglob("*"):
        if path.is_file() and _is_audio(path):
            audio_files.append(path)
    return sorted(audio_files)


def _prefer_master_candidate(audio_files: Iterable[Path]) -> Optional[Path]:
    candidates = [
        path
        for path in audio_files
        if any(keyword in path.name.lower() for keyword in MASTER_KEYWORDS)
    ]
    if len(candidates) == 1:
        return candidates[0]
    return None


def _flatten_suffix(path: Path) -> Path:
    if path.suffix.lower() in {".wav"}:
        return path
    return path.with_suffix(".wav")


def ingest() -> Optional[Path]:
    zip_path = _find_zip()
    if FIXTURE_DIR.exists():
        shutil.rmtree(FIXTURE_DIR)
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)

    extract_root = FIXTURE_DIR / "_extracted"
    if extract_root.exists():
        shutil.rmtree(extract_root)
    extract_root.mkdir(parents=True, exist_ok=True)

    print(f"Found zip: {zip_path}")
    print(f"Extracting to: {FIXTURE_DIR}")
    _safe_extract(zip_path, extract_root)
    _cleanup_noise(extract_root)

    audio_files = _relocate_audio_files(extract_root)
    master_candidate = _prefer_master_candidate(audio_files)

    STEMS_DIR.mkdir(parents=True, exist_ok=True)

    if master_candidate is None:
        for audio_file in audio_files:
            target = STEMS_DIR / _flatten_suffix(audio_file).name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(audio_file), str(target))
        _cleanup_noise(extract_root)
        print("No confident master found in the zip contents.")
        print(f"Please manually place the official master at: {MASTER_PATH}")
        return None

    for audio_file in audio_files:
        if audio_file == master_candidate:
            continue
        target = STEMS_DIR / _flatten_suffix(audio_file).name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(audio_file), str(target))

    candidate_target = MASTER_PATH
    candidate_target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(master_candidate), str(candidate_target))

    _cleanup_noise(extract_root)
    if extract_root.exists() and not any(extract_root.iterdir()):
        extract_root.rmdir()

    return candidate_target


if __name__ == "__main__":
    result = ingest()
    if result is None:
        sys.exit(2)
    print(f"Golden master: {result}")
    print(f"Stems directory populated: {STEMS_DIR}")
