from __future__ import annotations

import json
import pickle
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

import numpy as np
from sklearn.ensemble import RandomForestClassifier

from engine.memory import MixVault

try:  # pragma: no cover - optional runtime dependency
    import faiss
except Exception:  # pragma: no cover - graceful fallback if FAISS is unavailable
    faiss = None


GENRES = ("Hip-Hop", "Pop", "R&B", "Rock", "Electronic", "Indie")
MFCC_COUNT = 13
FEATURE_VECTOR_SIZE = 36


def _clamp(value: float, lower: float, upper: float) -> float:
    return float(max(lower, min(upper, value)))


def _normalize_vector(vector: np.ndarray) -> np.ndarray:
    vector = np.asarray(vector, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(vector))
    if norm <= 1e-12:
        return vector
    return vector / norm


def _feature_list(features: Dict[str, Any], key: str, expected: int = MFCC_COUNT) -> List[float]:
    value = features.get(key, [])
    if isinstance(value, np.ndarray):
        value = value.tolist()
    if not isinstance(value, list):
        return [0.0] * expected
    values = [float(v) for v in value[:expected]]
    if len(values) < expected:
        values.extend([0.0] * (expected - len(values)))
    return values


def vectorize_features(features: Dict[str, Any]) -> np.ndarray:
    vector: List[float] = [
        float(features.get("spectral_centroid_hz", 0.0)),
        float(features.get("spectral_rolloff_hz", 0.0)),
        float(features.get("rms_mean", 0.0)),
        float(features.get("rms_variance", 0.0)),
        float(features.get("crest_factor_db", 0.0)),
        float(features.get("stereo_width", 0.0)),
        float(features.get("transient_density", 0.0)),
        float(features.get("integrated_lufs", 0.0)),
        float(features.get("true_peak_db", 0.0)),
        float(features.get("vocal_forwardness_ratio", 0.0)),
    ]
    vector.extend(_feature_list(features, "mfcc_mean"))
    vector.extend(_feature_list(features, "mfcc_variance"))

    if len(vector) < FEATURE_VECTOR_SIZE:
        vector.extend([0.0] * (FEATURE_VECTOR_SIZE - len(vector)))
    elif len(vector) > FEATURE_VECTOR_SIZE:
        vector = vector[:FEATURE_VECTOR_SIZE]

    return np.asarray(vector, dtype=np.float32)


BASE_PROTOTYPES: Dict[str, np.ndarray] = {
    "Hip-Hop": np.asarray(
        [
            2200.0, 4200.0, 0.095, 0.002, 9.5, 0.55, 3.8, -7.5, -0.8, 1.15,
            12.0, 9.5, 7.2, 4.8, 2.8, 1.6, 0.4, -0.4, -1.0, -1.2, -1.0, -0.6, -0.3, 0.0, 0.2,
            1.6, 1.4, 1.1, 0.8, 0.5, 0.3, 0.1, 0.0, -0.1, -0.2, -0.2,
        ],
        dtype=np.float32,
    ),
    "Pop": np.asarray(
        [
            4100.0, 7800.0, 0.078, 0.0016, 8.0, 0.82, 4.5, -10.0, -1.0, 1.00,
            8.2, 7.8, 6.0, 4.0, 3.0, 2.2, 1.2, 0.6, 0.2, 0.0, -0.2, -0.4, -0.4, -0.2, 0.0,
            1.2, 1.0, 0.8, 0.5, 0.4, 0.2, 0.1, 0.0, -0.1, -0.1, -0.2,
        ],
        dtype=np.float32,
    ),
    "R&B": np.asarray(
        [
            2800.0, 5300.0, 0.082, 0.0018, 8.6, 0.70, 3.2, -12.0, -1.0, 1.22,
            10.4, 9.2, 7.5, 5.8, 4.0, 2.8, 1.7, 0.8, 0.3, 0.0, -0.1, -0.2, -0.1, 0.0, 0.1,
            1.0, 1.1, 1.0, 0.8, 0.6, 0.3, 0.2, 0.1, 0.0, -0.1, -0.2,
        ],
        dtype=np.float32,
    ),
    "Rock": np.asarray(
        [
            3400.0, 6100.0, 0.110, 0.0032, 10.8, 0.64, 4.0, -11.0, -1.0, 0.86,
            9.0, 8.1, 6.7, 5.5, 4.2, 3.1, 2.0, 1.1, 0.4, 0.1, -0.1, -0.2, -0.3, -0.3, -0.2,
            0.5, 0.6, 0.7, 0.7, 0.5, 0.4, 0.2, 0.0, -0.1, -0.2, -0.3,
        ],
        dtype=np.float32,
    ),
    "Electronic": np.asarray(
        [
            4800.0, 9200.0, 0.070, 0.0012, 7.2, 0.96, 5.4, -9.5, -0.8, 0.76,
            7.5, 6.5, 5.5, 4.5, 3.6, 2.6, 1.8, 1.0, 0.6, 0.3, 0.1, 0.0, -0.1, -0.1, -0.1,
            1.0, 0.9, 0.8, 0.7, 0.5, 0.3, 0.2, 0.1, 0.0, -0.1, -0.1,
        ],
        dtype=np.float32,
    ),
    "Indie": np.asarray(
        [
            2600.0, 5000.0, 0.084, 0.0020, 9.2, 0.72, 3.1, -13.0, -1.0, 0.94,
            10.0, 8.8, 7.1, 5.5, 4.0, 2.7, 1.6, 0.8, 0.4, 0.1, -0.1, -0.3, -0.4, -0.3, -0.2,
            0.7, 0.8, 0.8, 0.7, 0.5, 0.4, 0.2, 0.1, 0.0, -0.1, -0.2,
        ],
        dtype=np.float32,
    ),
}


BASE_TARGET_PROFILES: Dict[str, Dict[str, float]] = {
    "Hip-Hop": {
        "target_lufs": -7.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 1.5,
        "high_shelf_db": -0.5,
        "limiter_threshold": -1.0,
        "compressor_ratio": 4.0,
        "makeup_gain_db": 1.0,
    },
    "Pop": {
        "target_lufs": -9.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 0.5,
        "high_shelf_db": 1.0,
        "limiter_threshold": -1.2,
        "compressor_ratio": 2.8,
        "makeup_gain_db": 0.5,
    },
    "R&B": {
        "target_lufs": -11.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 1.0,
        "high_shelf_db": 0.2,
        "limiter_threshold": -1.2,
        "compressor_ratio": 3.2,
        "makeup_gain_db": 0.4,
    },
    "Rock": {
        "target_lufs": -10.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 0.2,
        "high_shelf_db": 0.8,
        "limiter_threshold": -1.0,
        "compressor_ratio": 3.8,
        "makeup_gain_db": 0.6,
    },
    "Electronic": {
        "target_lufs": -8.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 1.2,
        "high_shelf_db": 1.2,
        "limiter_threshold": -0.8,
        "compressor_ratio": 3.5,
        "makeup_gain_db": 0.8,
    },
    "Indie": {
        "target_lufs": -12.5,
        "max_true_peak": -0.3,
        "low_end_boost_db": 0.0,
        "high_shelf_db": 0.4,
        "limiter_threshold": -1.3,
        "compressor_ratio": 2.5,
        "makeup_gain_db": 0.3,
    },
}


class GenreClassifier:
    """
    Deterministic genre classifier based on extracted feature vectors.

    The model is intentionally synthetic when no persisted model exists. That
    keeps the local engine operational without requiring a separate training
    pipeline during early development.
    """

    def __init__(
        self,
        model_path: str | Path | None = None,
        random_state: int = 42,
    ) -> None:
        self.model_path = Path(model_path) if model_path else None
        self.random_state = random_state
        self._model = self._load_or_train_model()

    def _build_training_set(self) -> tuple[np.ndarray, np.ndarray]:
        rng = np.random.default_rng(self.random_state)
        samples: List[np.ndarray] = []
        labels: List[str] = []
        for genre, base_vector in BASE_PROTOTYPES.items():
            for _ in range(140):
                scale = np.maximum(np.abs(base_vector) * 0.04, 0.05)
                jitter = rng.normal(0.0, scale, size=base_vector.shape).astype(np.float32)
                sample = base_vector + jitter
                samples.append(sample)
                labels.append(genre)
        return np.stack(samples), np.asarray(labels)

    def _load_or_train_model(self) -> RandomForestClassifier:
        if self.model_path and self.model_path.exists():
            with self.model_path.open("rb") as fh:
                return pickle.load(fh)

        X, y = self._build_training_set()
        model = RandomForestClassifier(
            n_estimators=128,
            random_state=self.random_state,
            class_weight="balanced_subsample",
            max_depth=12,
            min_samples_leaf=2,
        )
        model.fit(X, y)

        if self.model_path:
            self.model_path.parent.mkdir(parents=True, exist_ok=True)
            with self.model_path.open("wb") as fh:
                pickle.dump(model, fh)
        return model

    def predict_genre(self, features: Dict[str, Any]) -> str:
        vector = vectorize_features(features).reshape(1, -1)
        prediction = self._model.predict(vector)[0]
        return str(prediction)

    def predict_proba(self, features: Dict[str, Any]) -> Dict[str, float]:
        vector = vectorize_features(features).reshape(1, -1)
        if hasattr(self._model, "predict_proba"):
            probs = self._model.predict_proba(vector)[0]
            return {
                str(label): float(prob)
                for label, prob in zip(self._model.classes_, probs)
            }
        genre = self.predict_genre(features)
        return {genre: 1.0}


class ReferenceMatcher:
    """
    Cosine-similarity reference matcher backed by FAISS when available.
    """

    def __init__(self, vault: MixVault | None = None) -> None:
        self.genre_order = list(BASE_TARGET_PROFILES.keys())
        self.reference_vectors = np.stack([BASE_PROTOTYPES[g] for g in self.genre_order]).astype(np.float32)
        self.reference_vectors = np.stack([_normalize_vector(v) for v in self.reference_vectors]).astype(np.float32)
        self.vault = vault or MixVault()
        self.index = None
        self.dynamic_vectors: np.ndarray | None = None
        self.dynamic_records: list[Dict[str, Any]] = []
        if faiss is not None:
            self.index = faiss.IndexFlatIP(FEATURE_VECTOR_SIZE)
            self.index.add(self.reference_vectors.copy())
        self.rebuild_index()

    @staticmethod
    def _json_or_dict(value: Any) -> Dict[str, Any]:
        if isinstance(value, dict):
            return dict(value)
        if isinstance(value, str):
            try:
                decoded = json.loads(value)
                if isinstance(decoded, dict):
                    return decoded
            except Exception:
                pass
        return {}

    def _build_dynamic_index(self) -> None:
        mixes = self.vault.fetch_successful_mixes()
        self.dynamic_records = mixes
        if not mixes:
            self.dynamic_vectors = None
            return

        vectors: list[np.ndarray] = []
        for row in mixes:
            features = row.get("raw_features_json") or {}
            vectors.append(_normalize_vector(vectorize_features(features)))
        self.dynamic_vectors = np.stack(vectors).astype(np.float32)

        if faiss is not None:
            dynamic_index = faiss.IndexFlatIP(FEATURE_VECTOR_SIZE)
            dynamic_index.add(self.dynamic_vectors.copy())
            self.index = dynamic_index
        else:
            self.index = None

    def rebuild_index(self) -> None:
        self._build_dynamic_index()

    def _nearest_genre(self, features: Dict[str, Any]) -> tuple[str, float]:
        vector = _normalize_vector(vectorize_features(features))
        if self.index is not None and faiss is not None:
            scores, indices = self.index.search(vector.reshape(1, -1).astype(np.float32), 1)
            idx = int(indices[0][0])
            score = float(scores[0][0])
            if self.dynamic_records and idx < len(self.dynamic_records):
                row = self.dynamic_records[idx]
                genre = row.get("genre_label") or self.genre_order[0]
                return str(genre), score
            return self.genre_order[idx % len(self.genre_order)], score

        sims = self.reference_vectors @ vector
        idx = int(np.argmax(sims))
        return self.genre_order[idx], float(sims[idx])

    def get_target_profile(self, genre: str, features: Dict[str, Any]) -> Dict[str, float | str]:
        matched_genre, similarity = self._nearest_genre(features)
        chosen_genre = genre if genre in BASE_TARGET_PROFILES else matched_genre
        base = dict(BASE_TARGET_PROFILES[chosen_genre])

        if self.dynamic_records and self.dynamic_vectors is not None:
            vector = _normalize_vector(vectorize_features(features))
            if faiss is not None and self.index is not None:
                scores, indices = self.index.search(vector.reshape(1, -1).astype(np.float32), 1)
                idx = int(indices[0][0])
            else:
                sims = self.dynamic_vectors @ vector
                idx = int(np.argmax(sims))
            if 0 <= idx < len(self.dynamic_records):
                historical_targets = self._json_or_dict(self.dynamic_records[idx].get("applied_dsp_targets_json", {}))
                if historical_targets:
                    base.update(historical_targets)

        centroid = float(features.get("spectral_centroid_hz", 0.0))
        rolloff = float(features.get("spectral_rolloff_hz", 0.0))
        lufs = float(features.get("integrated_lufs", base["target_lufs"]))
        crest = float(features.get("crest_factor_db", 0.0))
        width = float(features.get("stereo_width", 0.0))
        vocal_forwardness = float(features.get("vocal_forwardness_ratio", 1.0))

        base["target_lufs"] = _clamp(base["target_lufs"] + _clamp(( -10.0 - lufs) * 0.15, -1.5, 1.0), -16.0, -6.0)
        base["max_true_peak"] = -0.3
        base["low_end_boost_db"] = _clamp(base["low_end_boost_db"] + _clamp((3000.0 - centroid) / 2500.0, -1.0, 1.0), -4.0, 3.0)
        base["high_shelf_db"] = _clamp(base["high_shelf_db"] + _clamp((rolloff - 5000.0) / 3500.0, -1.0, 1.0), -4.0, 3.0)
        base["limiter_threshold"] = _clamp(base["limiter_threshold"], -6.0, -0.3)
        base["compressor_ratio"] = _clamp(base["compressor_ratio"] + _clamp((crest - 9.0) * 0.15, -1.0, 1.5), 1.5, 8.0)
        base["makeup_gain_db"] = _clamp(base["target_lufs"] - lufs, -6.0, 6.0)
        base["stereo_width_bias"] = _clamp(width, 0.0, 3.0)
        base["vocal_forwardness_bias"] = _clamp(vocal_forwardness, 0.0, 4.0)
        base["matched_genre"] = chosen_genre
        base["reference_similarity"] = _clamp(similarity, -1.0, 1.0)
        base["dynamic_history_size"] = len(self.dynamic_records)
        return base
