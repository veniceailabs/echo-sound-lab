from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.proof_trainer import ProofMixTrainer


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Echo Sound Lab proof mix trainer.")
    parser.add_argument("--beat", required=True, help="Path to beat/instrumental WAV.")
    parser.add_argument("--vocal", action="append", required=True, help="Path to a vocal print. Repeat for multiple files.")
    parser.add_argument("--reference", help="Optional mastered reference for timing alignment.")
    parser.add_argument(
        "--alignment-anchor",
        action="append",
        help="Optional full-length session stem or stem directory used to recover exact timeline placement.",
    )
    parser.add_argument("--style", default="proof_mix_trainer", help="Style hint, such as Drake/40 or Navy Blue.")
    parser.add_argument("--output", required=True, help="Output WAV path.")
    parser.add_argument("--accept", action="store_true", help="Record the render into MixVault.")
    parser.add_argument("--feedback", default="{}", help="JSON feedback payload for MixVault.")
    args = parser.parse_args()

    feedback = json.loads(args.feedback)
    trainer = ProofMixTrainer()
    result = trainer.render_proof(
        beat_path=args.beat,
        vocal_paths=args.vocal,
        output_path=args.output,
        reference_path=args.reference,
        alignment_anchor_paths=args.alignment_anchor,
        reference_style=args.style,
        accept_to_vault=args.accept,
        feedback=feedback,
    )
    print(json.dumps(result.to_dict(), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
