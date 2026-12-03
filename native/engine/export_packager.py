from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from typing import Optional

from mutagen.easyid3 import EasyID3
from mutagen.id3 import ID3NoHeaderError


def _safe_slug(value: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in value.strip())
    return "_".join(part for part in cleaned.split("_") if part) or "Echo_Sound_Lab"


class DistroPackager:
    def __init__(self, output_dir: Optional[Path | str] = None, sandbox_dir: Optional[Path | str] = None) -> None:
        default_dir = Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "release_archives"
        self.output_dir = Path(os.getenv("ESL_RELEASE_DIR", str(output_dir or default_dir))).expanduser()
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.sandbox_dir = Path(sandbox_dir).expanduser().resolve() if sandbox_dir else None
        if self.sandbox_dir is not None:
            self.output_dir = self._assert_inside(self.output_dir.resolve())

    def create_release_archive(
        self,
        master_wav_path: str | Path,
        artist_name: str,
        track_title: str,
        notes_text: str,
    ) -> Path:
        master_path = Path(master_wav_path).expanduser().resolve()
        if not master_path.exists():
            raise FileNotFoundError(f"Master WAV not found: {master_path}")
        if self.sandbox_dir is not None:
            master_path = self._assert_inside(master_path)

        artist_slug = _safe_slug(artist_name)
        title_slug = _safe_slug(track_title)
        work_dir = self.output_dir / f"{artist_slug}_{title_slug}"
        if work_dir.exists():
            shutil.rmtree(work_dir)
        work_dir.mkdir(parents=True, exist_ok=True)

        wav_copy = work_dir / f"{artist_slug}_{title_slug}_Master_24bit.wav"
        shutil.copy2(master_path, wav_copy)

        mp3_path = work_dir / f"{artist_slug}_{title_slug}_Promo_320.mp3"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(master_path),
                "-codec:a",
                "libmp3lame",
                "-b:a",
                "320k",
                str(mp3_path),
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        self._write_id3(mp3_path, artist_name, track_title)

        notes_path = work_dir / "producer_notes.txt"
        notes_path.write_text(notes_text or "No producer notes supplied.", encoding="utf-8")

        archive_path = self.output_dir / f"{artist_slug}_{title_slug}_Distro_Ready.zip"
        if archive_path.exists():
            archive_path.unlink()
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for item in (wav_copy, mp3_path, notes_path):
                archive.write(item, arcname=item.name)
        return archive_path

    def _write_id3(self, mp3_path: Path, artist_name: str, track_title: str) -> None:
        try:
            tags = EasyID3(mp3_path)
        except ID3NoHeaderError:
            tags = EasyID3()
        tags["artist"] = artist_name
        tags["title"] = track_title
        tags.save(mp3_path)

    def _assert_inside(self, path: Path) -> Path:
        if self.sandbox_dir is None:
            return path
        path.resolve().relative_to(self.sandbox_dir)
        return path
