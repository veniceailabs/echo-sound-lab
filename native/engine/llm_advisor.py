from __future__ import annotations

from typing import Any, Dict, Iterable

import requests


class LocalOllamaAdvisor:
    """
    Local-only helper for producer notes via Ollama.

    The advisor is intentionally non-critical: if the daemon is unavailable or
    returns an unexpected payload, the core falls back to a deterministic string
    instead of interrupting mastering.
    """

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:11434",
        model: str = "llama3",
        timeout_seconds: float = 8.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout_seconds = timeout_seconds

    @staticmethod
    def _stringify_lines(values: Any) -> str:
        if values is None:
            return "[]"
        if isinstance(values, (list, tuple, set)):
            return "[" + ", ".join(str(value) for value in values) + "]"
        return str(values)

    def generate_producer_notes(self, analysis_metrics: Dict[str, Any], warning_flags: Iterable[str] | None) -> str:
        prompt = (
            "You are an expert audio engineer. Review these metrics: "
            f"{analysis_metrics} and warnings: {self._stringify_lines(list(warning_flags or []))}. "
            "Provide 2 sentences of practical advice for the user."
        )

        try:
            response = requests.post(
                f"{self.base_url}/api/generate",
                json={
                    "model": self.model,
                    "prompt": prompt,
                    "stream": False,
                },
                timeout=self.timeout_seconds,
            )
            response.raise_for_status()
            payload = response.json()
            generated = str(payload.get("response", "")).strip()
            if generated:
                return generated
        except Exception:
            pass

        return (
            "Local Ollama is unavailable, so the engine is using deterministic guidance. "
            "Review the LUFS and true-peak values against the target profile, then make the smallest safe gain move before re-rendering."
        )
