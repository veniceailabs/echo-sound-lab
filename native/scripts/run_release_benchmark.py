from __future__ import annotations

import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.release_benchmark import build_release_benchmark_report


def main() -> int:
    report = build_release_benchmark_report()
    output_path = REPO_ROOT / "data" / "release_benchmark.json"
    output_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    print(f"Saved release benchmark to: {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
