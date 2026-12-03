from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Callable, Dict

from engine.manifest import SessionManifest


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def verify_repeated_render_determinism(
    manifest: SessionManifest,
    render_once: Callable[[int], str | Path],
    *,
    repeats: int = 2,
) -> Dict[str, Any]:
    if repeats < 2:
        raise ValueError("repeats must be at least 2")

    runs: list[Dict[str, Any]] = []
    seen_hashes: set[str] = set()
    for index in range(repeats):
        output_path = Path(render_once(index)).expanduser().resolve()
        output_sha256 = sha256_file(output_path)
        seen_hashes.add(output_sha256)
        runs.append(
            {
                "run_index": index,
                "output_path": str(output_path),
                "output_sha256": output_sha256,
                "output_size_bytes": int(output_path.stat().st_size),
            }
        )

    return {
        "engine_version": manifest.engine_version,
        "session_id": str(manifest.session_id),
        "manifest_hash": manifest.manifest_hash,
        "repeats": repeats,
        "deterministic": len(seen_hashes) == 1,
        "runs": runs,
    }
