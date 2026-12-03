from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import pyloudnorm as pyln
import torch
import torch.nn.functional as F
from scipy.ndimage import uniform_filter1d

try:  # pragma: no cover - optional runtime dependency
    from pedalboard import (
        Compressor,
        Distortion,
        Gain,
        HighShelfFilter,
        HighpassFilter,
        Limiter,
        LowShelfFilter,
        LowpassFilter,
        Pedalboard,
        Reverb,
    )
except Exception:  # pragma: no cover - graceful import fallback
    Compressor = Distortion = Gain = HighShelfFilter = HighpassFilter = Limiter = LowShelfFilter = LowpassFilter = Pedalboard = Reverb = None

from engine.manifest import SessionManifest
from engine.profiles import get_profile
from engine.separator import DemucsSeparator
from utils.audio_io import (
    DEFAULT_SAMPLE_RATE,
    ensure_standardized_audio,
    load_audio_tensor,
    save_audio_tensor_as_wav,
)


PRIMARY_VOCAL_ROLES = {"lead", "alternate_lead", "intro", "outro"}
SUPPORT_VOCAL_ROLES = {"double", "harmony", "adlib", "throw"}


class ActionAuthority:
    """
    Deterministic governance layer for mastering parameters.

    The policy hard-caps any requested moves before the DSP chain receives them.
    """

    @staticmethod
    def _clamp_eq(value: float) -> float:
        if value > 0.0:
            return float(min(value, 3.0))
        return float(max(value, -4.0))

    @staticmethod
    def _warning_flags(profile_targets: Dict[str, Any]) -> List[str]:
        warnings: List[str] = []
        targets = dict(profile_targets or {})

        eq_keys = {
            "low_end_boost_db": ("low-end boost", 3.0, -4.0),
            "high_shelf_db": ("high shelf", 3.0, -4.0),
            "low_shelf_db": ("low shelf", 3.0, -4.0),
            "mid_eq_db": ("mid EQ", 3.0, -4.0),
            "eq_boost_db": ("EQ boost", 3.0, -4.0),
            "eq_cut_db": ("EQ cut", 3.0, -4.0),
        }

        for key, (label, boost_limit, cut_limit) in eq_keys.items():
            if key not in targets:
                continue
            try:
                value = float(targets[key])
            except (TypeError, ValueError):
                continue
            if value > boost_limit:
                warnings.append(f"{label} exceeds +{boost_limit:.1f} dB broadcast-safe headroom")
            if value < cut_limit:
                warnings.append(f"{label} exceeds {cut_limit:.1f} dB cut safety margin")

        if "limiter_threshold" in targets:
            try:
                limiter_threshold = float(targets["limiter_threshold"])
                if limiter_threshold < -6.0:
                    warnings.append("Limiter threshold is beyond the conservative broadcast floor")
            except (TypeError, ValueError):
                pass

        if "max_true_peak" in targets:
            try:
                max_true_peak = float(targets["max_true_peak"])
                if max_true_peak > -0.3:
                    warnings.append("True Peak ceiling is above conservative delivery guidance")
            except (TypeError, ValueError):
                pass

        if "target_lufs" in targets:
            try:
                target_lufs = float(targets["target_lufs"])
                if target_lufs > -6.0:
                    warnings.append("Target LUFS is louder than conservative broadcast guidance")
            except (TypeError, ValueError):
                pass

        return warnings

    @staticmethod
    def enforce_bounds(profile_targets: Dict[str, Any], override_bounds: bool = False) -> Dict[str, Any]:
        bounded = dict(profile_targets or {})
        warning_flag = ActionAuthority._warning_flags(bounded) if override_bounds else []

        if override_bounds:
            bounded["warning_flag"] = warning_flag
            return bounded

        for key in list(bounded.keys()):
            if key in {"low_end_boost_db", "high_shelf_db", "low_shelf_db", "mid_eq_db", "eq_boost_db", "eq_cut_db"}:
                bounded[key] = ActionAuthority._clamp_eq(float(bounded[key]))

        if "limiter_threshold" in bounded:
            bounded["limiter_threshold"] = float(max(float(bounded["limiter_threshold"]), -6.0))

        if "max_true_peak" in bounded:
            bounded["max_true_peak"] = float(min(float(bounded["max_true_peak"]), -0.3))
        else:
            bounded["max_true_peak"] = -0.3

        if "target_lufs" in bounded:
            bounded["target_lufs"] = float(np.clip(float(bounded["target_lufs"]), -24.0, -6.0))

        if "compressor_ratio" in bounded:
            bounded["compressor_ratio"] = float(np.clip(float(bounded["compressor_ratio"]), 1.0, 12.0))

        if "makeup_gain_db" in bounded:
            bounded["makeup_gain_db"] = float(np.clip(float(bounded["makeup_gain_db"]), -12.0, 12.0))

        bounded["warning_flag"] = warning_flag
        return bounded


class VocalBusProcessor:
    """
    Profile-specific vocal treatment before recombination.
    """

    def __init__(self, sample_rate: int = DEFAULT_SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.device = self._select_device()

    @staticmethod
    def _require_pedalboard() -> None:
        if Pedalboard is None:
            raise RuntimeError(
                "pedalboard is required for vocal bus processing but is not installed."
            )

    @staticmethod
    def _select_device() -> torch.device:
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return torch.device("mps")
        return torch.device("cpu")

    @staticmethod
    def _prepare_tensor(audio: torch.Tensor) -> torch.Tensor:
        tensor = audio.detach().clone().to(torch.float32)
        if tensor.dim() == 1:
            tensor = tensor.unsqueeze(0)
        if tensor.dim() == 2 and tensor.shape[0] > tensor.shape[1] and tensor.shape[1] <= 8:
            tensor = tensor.transpose(0, 1)
        return tensor.contiguous()

    @staticmethod
    def _to_numpy_stereo(tensor: torch.Tensor) -> np.ndarray:
        prepared = VocalBusProcessor._prepare_tensor(tensor).detach().to("cpu").numpy().astype(np.float32, copy=False)
        if prepared.ndim == 1:
            prepared = prepared.reshape(1, -1)
        if prepared.shape[0] == 1:
            prepared = np.repeat(prepared, 2, axis=0)
        return prepared

    def _mono(self, tensor: torch.Tensor) -> np.ndarray:
        stereo = self._to_numpy_stereo(tensor)
        return stereo.mean(axis=0).astype(np.float32, copy=False)

    def _band_energy(self, mono: np.ndarray, low_hz: float, high_hz: float) -> float:
        if mono.size == 0:
            return 0.0
        spectrum = np.fft.rfft(mono)
        freqs = np.fft.rfftfreq(mono.size, d=1.0 / float(self.sample_rate))
        mask = (freqs >= low_hz) & (freqs <= high_hz)
        if not np.any(mask):
            return 0.0
        return float(np.mean(np.abs(spectrum[mask]) ** 2))

    def analyze_vocal_stem(self, vocal_tensor: torch.Tensor) -> Dict[str, Any]:
        mono = self._mono(vocal_tensor)
        if mono.size == 0:
            return {
                "peak_dbfs": -120.0,
                "clipping_detected": False,
                "noise_floor_dbfs": -120.0,
                "room_noise_dbfs": -120.0,
                "sibilance_ratio": 0.0,
                "harshness_ratio": 0.0,
                "proximity_ratio": 0.0,
                "plosive_score": 0.0,
                "recommended_actions": [],
            }

        peak = float(np.max(np.abs(mono)))
        peak_dbfs = float(20.0 * np.log10(max(peak, 1e-9)))
        clipping_detected = peak >= 0.98

        frame = max(256, int(self.sample_rate * 0.02))
        hop = max(128, frame // 2)
        if mono.size < frame:
            frames = mono.reshape(1, -1)
        else:
            frame_count = 1 + max(0, (mono.size - frame) // hop)
            frames = np.stack([mono[index * hop : index * hop + frame] for index in range(frame_count)], axis=0)
        frame_rms = np.sqrt(np.mean(np.square(frames), axis=1) + 1e-12)
        noise_floor_dbfs = float(20.0 * np.log10(max(float(np.percentile(frame_rms, 10)), 1e-9)))
        room_noise_dbfs = float(20.0 * np.log10(max(float(np.percentile(frame_rms, 25)), 1e-9)))

        body_energy = self._band_energy(mono, 200.0, 5000.0)
        upper_energy = self._band_energy(mono, 5000.0, 10000.0)
        presence_energy = self._band_energy(mono, 2000.0, 4000.0)
        low_energy = self._band_energy(mono, 80.0, 220.0)
        low_mid_energy = self._band_energy(mono, 220.0, 1200.0)
        low_presence_energy = self._band_energy(mono, 20.0, 180.0)

        sibilance_ratio = float(upper_energy / max(body_energy, 1e-9))
        harshness_ratio = float(presence_energy / max(body_energy + upper_energy, 1e-9))
        proximity_ratio = float(low_energy / max(low_mid_energy, 1e-9))
        plosive_score = float(low_presence_energy / max(body_energy, 1e-9))

        recommended_actions: List[str] = []
        if clipping_detected:
            recommended_actions.append("apply_peak_recovery")
        if sibilance_ratio > 0.12:
            recommended_actions.append("apply_deesser")
        if harshness_ratio > 0.18:
            recommended_actions.append("apply_presence_notch")
        if proximity_ratio > 0.95:
            recommended_actions.append("trim_proximity_buildup")
        if room_noise_dbfs > -38.0:
            recommended_actions.append("tighten_noise_gate")
        if plosive_score > 0.22:
            recommended_actions.append("tame_plosives")

        return {
            "peak_dbfs": peak_dbfs,
            "clipping_detected": clipping_detected,
            "noise_floor_dbfs": noise_floor_dbfs,
            "room_noise_dbfs": room_noise_dbfs,
            "sibilance_ratio": sibilance_ratio,
            "harshness_ratio": harshness_ratio,
            "proximity_ratio": proximity_ratio,
            "plosive_score": plosive_score,
            "recommended_actions": recommended_actions,
        }

    def _apply_band_attenuation(
        self,
        tensor: torch.Tensor,
        *,
        low_hz: float,
        high_hz: float,
        gain_db: float,
    ) -> torch.Tensor:
        prepared = self._prepare_tensor(tensor).to("cpu")
        spectrum = torch.fft.rfft(prepared, dim=-1)
        freqs = torch.fft.rfftfreq(prepared.shape[-1], d=1.0 / float(self.sample_rate))
        band_mask = ((freqs >= low_hz) & (freqs <= high_hz)).to(spectrum.dtype).reshape(1, -1)
        gain = float(10.0 ** (gain_db / 20.0))
        adjusted = spectrum * (1.0 + ((gain - 1.0) * band_mask))
        return torch.fft.irfft(adjusted, n=prepared.shape[-1], dim=-1).to(self.device)

    def _detect_phrase_regions(
        self,
        tensor: torch.Tensor,
        *,
        min_phrase_ms: float = 140.0,
        min_gap_ms: float = 110.0,
    ) -> List[Dict[str, int]]:
        mono = self._mono(tensor)
        if mono.size == 0:
            return []
        frame = max(256, int(self.sample_rate * 0.03))
        hop = max(128, frame // 2)
        if mono.size < frame:
            frames = mono.reshape(1, -1)
        else:
            frame_count = 1 + max(0, (mono.size - frame) // hop)
            frames = np.stack([mono[index * hop : index * hop + frame] for index in range(frame_count)], axis=0)
        rms = np.sqrt(np.mean(np.square(frames), axis=1) + 1e-12)
        noise_floor = float(np.percentile(rms, 20))
        threshold = max(noise_floor * 2.5, float(np.max(rms)) * 0.12, 0.003)
        active = rms > threshold
        min_phrase_frames = max(1, int(round((min_phrase_ms / 1000.0) * self.sample_rate / hop)))
        min_gap_frames = max(1, int(round((min_gap_ms / 1000.0) * self.sample_rate / hop)))

        phrases: List[Dict[str, int]] = []
        start_frame: int | None = None
        for index, is_active in enumerate(active.tolist()):
            if is_active and start_frame is None:
                start_frame = index
            elif not is_active and start_frame is not None:
                if index - start_frame >= min_phrase_frames:
                    phrases.append({"start_sample": start_frame * hop, "end_sample": min(mono.size, index * hop + frame)})
                start_frame = None
        if start_frame is not None and len(active) - start_frame >= min_phrase_frames:
            phrases.append({"start_sample": start_frame * hop, "end_sample": mono.size})

        if not phrases:
            return []

        merged: List[Dict[str, int]] = [phrases[0]]
        for phrase in phrases[1:]:
            previous = merged[-1]
            gap_frames = int(round((phrase["start_sample"] - previous["end_sample"]) / hop))
            if gap_frames <= min_gap_frames:
                previous["end_sample"] = phrase["end_sample"]
            else:
                merged.append(phrase)
        return merged

    @staticmethod
    def _target_phrase_rms(role: str) -> float:
        normalized = (role or "lead").lower()
        targets = {
            "hook": 0.16,
            "verse": 0.125,
            "lead": 0.125,
            "intro": 0.11,
            "outro": 0.11,
            "support": 0.085,
            "hook_support": 0.095,
            "double": 0.09,
            "harmony": 0.09,
            "adlib": 0.075,
            "throw": 0.07,
        }
        return float(targets.get(normalized, 0.11))

    def _apply_phrase_rider(
        self,
        tensor: torch.Tensor,
        *,
        role: str,
        max_gain_db: float = 6.0,
        attack_ms: float = 15.0,
        release_ms: float = 120.0,
    ) -> tuple[torch.Tensor, Dict[str, Any]]:
        prepared = self._prepare_tensor(tensor).to(self.device)
        phrases = self._detect_phrase_regions(prepared)
        if not phrases:
            return prepared, {"role": role, "phrase_count": 0, "events": []}

        target_rms = self._target_phrase_rms(role)
        attack_samples = max(1, int(round((attack_ms / 1000.0) * self.sample_rate)))
        release_samples = max(1, int(round((release_ms / 1000.0) * self.sample_rate)))
        output = prepared.clone()
        events: List[Dict[str, Any]] = []

        for phrase in phrases:
            start = int(phrase["start_sample"])
            end = int(phrase["end_sample"])
            segment = output[:, start:end]
            if segment.numel() == 0:
                continue
            current_rms = float(torch.sqrt(torch.mean(segment.pow(2)) + 1e-12).item())
            gain_db = float(np.clip(20.0 * np.log10(max(target_rms, 1e-9) / max(current_rms, 1e-9)), -max_gain_db, max_gain_db))
            gain_linear = float(10.0 ** (gain_db / 20.0))
            if end - start <= attack_samples + release_samples:
                envelope = torch.full((end - start,), gain_linear, device=output.device, dtype=output.dtype)
            else:
                sustain = max(0, end - start - attack_samples - release_samples)
                attack_curve = torch.linspace(1.0, gain_linear, attack_samples, device=output.device, dtype=output.dtype)
                sustain_curve = torch.full((sustain,), gain_linear, device=output.device, dtype=output.dtype)
                release_curve = torch.linspace(gain_linear, 1.0, release_samples, device=output.device, dtype=output.dtype)
                envelope = torch.cat([attack_curve, sustain_curve, release_curve], dim=0)
                if envelope.shape[0] < end - start:
                    envelope = F.pad(envelope, (0, (end - start) - envelope.shape[0]), value=gain_linear)
                else:
                    envelope = envelope[: end - start]
            output[:, start:end] = output[:, start:end] * envelope.unsqueeze(0)
            events.append(
                {
                    "start_ms": int(round((start / float(self.sample_rate)) * 1000.0)),
                    "end_ms": int(round((end / float(self.sample_rate)) * 1000.0)),
                    "gain_db": gain_db,
                    "target_rms": target_rms,
                    "measured_rms": current_rms,
                }
            )

        gate_floor = 0.12 if role not in {"adlib", "throw", "support", "hook_support"} else 0.04
        previous_end = 0
        for phrase in phrases:
            gap_start = previous_end
            gap_end = int(phrase["start_sample"])
            if gap_end > gap_start:
                output[:, gap_start:gap_end] *= gate_floor
            previous_end = int(phrase["end_sample"])
        if previous_end < output.shape[-1]:
            output[:, previous_end:] *= gate_floor

        return output, {"role": role, "phrase_count": len(events), "events": events}

    @staticmethod
    def _delay_tensor(tensor: torch.Tensor, delay_samples: int, gain: float, right_offset: int = 0) -> torch.Tensor:
        delayed = torch.zeros_like(tensor)
        if delay_samples >= tensor.shape[-1]:
            return delayed
        delayed[0, delay_samples:] = tensor[0, : tensor.shape[-1] - delay_samples] * gain
        effective_right_delay = min(tensor.shape[-1], max(0, delay_samples + right_offset))
        if effective_right_delay < tensor.shape[-1]:
            delayed[1, effective_right_delay:] = tensor[1, : tensor.shape[-1] - effective_right_delay] * gain
        return delayed

    def _build_send_control(self, dry_tensor: torch.Tensor, threshold: float) -> torch.Tensor:
        dry_mono = dry_tensor.mean(dim=0, keepdim=True).abs()
        frame_size = max(256, int(self.sample_rate * 0.015))
        frame_size = min(frame_size, max(256, dry_mono.shape[-1]))
        envelope = F.avg_pool1d(dry_mono.pow(2), kernel_size=frame_size, stride=1, padding=frame_size // 2)
        envelope = torch.sqrt(torch.clamp(envelope[..., : dry_mono.shape[-1]], min=1e-12))
        return torch.clamp((envelope - threshold) / max(threshold, 1e-6), 0.0, 1.0)

    def _fold_down_preserves_lead(self, dry_tensor: torch.Tensor, wet_tensor: torch.Tensor) -> Dict[str, Any]:
        dry_mono = dry_tensor.mean(dim=0)
        folded = (dry_tensor + wet_tensor).mean(dim=0)
        dry_norm = dry_mono - torch.mean(dry_mono)
        folded_norm = folded - torch.mean(folded)
        denominator = torch.linalg.norm(dry_norm) * torch.linalg.norm(folded_norm)
        correlation = float((torch.dot(dry_norm, folded_norm) / denominator).item()) if float(denominator.item()) > 1e-9 else 1.0
        dry_rms = float(torch.sqrt(torch.mean(dry_mono.pow(2)) + 1e-12).item())
        folded_rms = float(torch.sqrt(torch.mean(folded.pow(2)) + 1e-12).item())
        return {
            "mono_correlation": correlation,
            "dry_mono_rms": dry_rms,
            "wet_fold_rms": folded_rms,
            "lead_preserved": correlation >= 0.85,
        }

    def _apply_aux_sends(
        self,
        tensor: torch.Tensor,
        *,
        role: str,
        profile_name: str,
    ) -> tuple[torch.Tensor, Dict[str, Any]]:
        dry = self._prepare_tensor(tensor).to(self.device)
        role_name = (role or "lead").lower()
        threshold = 0.004 if role_name in PRIMARY_VOCAL_ROLES or role_name == "hook" else 0.0025
        control = self._build_send_control(dry, threshold)

        sends: Dict[str, Dict[str, float]] = {}
        wet = torch.zeros_like(dry)

        def add_send(name: str, return_tensor: torch.Tensor, level_db: float, duck_amount: float) -> None:
            nonlocal wet
            gain = float(10.0 ** (level_db / 20.0))
            duck_curve = 1.0 - (duck_amount * control)
            shaped = return_tensor * gain * duck_curve
            wet = wet + shaped
            sends[name] = {
                "level_db": level_db,
                "duck_amount": duck_amount,
            }

        if role_name in PRIMARY_VOCAL_ROLES or role_name == "hook":
            add_send("room", self._delay_tensor(dry, int(self.sample_rate * 0.018), 0.35, right_offset=13), -21.0, 0.35)
            plate = (
                self._delay_tensor(dry, int(self.sample_rate * 0.036), 0.24, right_offset=19)
                + self._delay_tensor(dry, int(self.sample_rate * 0.071), 0.16, right_offset=31)
                + self._delay_tensor(dry, int(self.sample_rate * 0.109), 0.11, right_offset=47)
            )
            add_send("plate", plate, -24.0, 0.52)
            slap = self._delay_tensor(dry, int(self.sample_rate * 0.024), 0.45, right_offset=9)
            add_send("slap", slap, -20.5, 0.30)
            quarter = (
                self._delay_tensor(dry, int(self.sample_rate * 0.182), 0.22, right_offset=23)
                + self._delay_tensor(dry, int(self.sample_rate * 0.364), 0.11, right_offset=41)
            )
            add_send("delay", quarter, -26.0, 0.60)
        else:
            add_send("room", self._delay_tensor(dry, int(self.sample_rate * 0.015), 0.28, right_offset=7), -25.0, 0.25)
            add_send("slap", self._delay_tensor(dry, int(self.sample_rate * 0.020), 0.24, right_offset=5), -28.0, 0.25)

        compatibility = self._fold_down_preserves_lead(dry, wet)
        return dry + wet, {"role": role, "profile_name": profile_name, "sends": sends, "mono_compatibility": compatibility}

    def _apply_corrective_processing(
        self,
        tensor: torch.Tensor,
        diagnostics: Dict[str, Any],
    ) -> torch.Tensor:
        corrected = self._prepare_tensor(tensor).to(self.device)
        peak = float(torch.max(torch.abs(corrected)).item()) if corrected.numel() else 0.0
        if diagnostics.get("clipping_detected") and peak > 0.0:
            corrected = corrected * float(min(0.98 / peak, 1.0))
        if float(diagnostics.get("sibilance_ratio", 0.0)) > 0.12:
            corrected = self._apply_band_attenuation(corrected, low_hz=5000.0, high_hz=10000.0, gain_db=-2.5)
        if float(diagnostics.get("harshness_ratio", 0.0)) > 0.18:
            corrected = self._apply_band_attenuation(corrected, low_hz=2200.0, high_hz=4200.0, gain_db=-1.8)
        if float(diagnostics.get("proximity_ratio", 0.0)) > 0.95:
            corrected = self._apply_band_attenuation(corrected, low_hz=70.0, high_hz=220.0, gain_db=-2.0)
        if float(diagnostics.get("plosive_score", 0.0)) > 0.22:
            corrected = self._apply_band_attenuation(corrected, low_hz=20.0, high_hz=180.0, gain_db=-2.5)
        return corrected

    def _chain_for_profile(self, profile_name: str) -> list[Any]:
        self._require_pedalboard()

        premium_vocal_profiles = {
            "diverze_signature",
            "mixed_by_ali_crisp",
            "navy_blue_underground",
            "40_toronto_depth",
        }

        if profile_name in premium_vocal_profiles:
            if profile_name == "diverze_signature":
                chain: list[Any] = [
                    HighpassFilter(cutoff_frequency_hz=85.0),
                    Compressor(
                        threshold_db=-24.0,
                        ratio=4.0,
                        attack_ms=2.0,
                        release_ms=40.0,
                    ),
                    Compressor(
                        threshold_db=-18.0,
                        ratio=2.0,
                        attack_ms=12.0,
                        release_ms=250.0,
                    ),
                    Gain(gain_db=-1.0),
                    HighShelfFilter(cutoff_frequency_hz=8000.0, gain_db=1.5, q=0.707),
                ]
                if Reverb is not None:
                    try:
                        chain.append(
                            Reverb(
                                room_size=0.12,
                                damping=0.58,
                                wet_level=0.015,
                                dry_level=0.985,
                            )
                        )
                    except Exception:
                        pass
                return chain

            distortion = Distortion(drive_db=0.8)
            try:
                distortion.mix = 0.03  # type: ignore[attr-defined]
            except Exception:
                pass
            chain: list[Any] = [
                HighpassFilter(cutoff_frequency_hz=80.0),
                Compressor(
                    threshold_db=-22.0,
                    ratio=4.2,
                    attack_ms=2.5,
                    release_ms=65.0,
                ),
                Compressor(
                    threshold_db=-20.0,
                    ratio=2.3,
                    attack_ms=14.0,
                    release_ms=180.0,
                ),
                Gain(gain_db=0.5),
                distortion,
                HighShelfFilter(cutoff_frequency_hz=8000.0, gain_db=2.0, q=0.707),
            ]
            if Reverb is not None:
                try:
                    reverb = Reverb(room_size=0.3, damping=0.5, wet_level=0.08, dry_level=0.92)
                    chain.append(reverb)
                except Exception:
                    pass
            return chain

        if profile_name == "navy_blue_underground":
            return [
                HighpassFilter(cutoff_frequency_hz=80.0),
                Distortion(drive_db=2.0),
                Compressor(
                    threshold_db=-18.0,
                    ratio=3.0,
                    attack_ms=14.0,
                    release_ms=120.0,
                ),
            ]

        if profile_name == "mixed_by_ali_crisp":
            return [
                HighShelfFilter(cutoff_frequency_hz=8000.0, gain_db=2.0, q=0.707),
                Compressor(
                    threshold_db=-22.0,
                    ratio=4.2,
                    attack_ms=2.5,
                    release_ms=65.0,
                ),
            ]

        if profile_name == "40_toronto_depth":
            return [
                HighpassFilter(cutoff_frequency_hz=95.0),
                Compressor(
                    threshold_db=-26.0,
                    ratio=5.2,
                    attack_ms=1.5,
                    release_ms=80.0,
                ),
            ]

        return [
            HighpassFilter(cutoff_frequency_hz=85.0),
            Compressor(
                threshold_db=-20.0,
                ratio=3.0,
                attack_ms=8.0,
                release_ms=100.0,
            ),
        ]

    def process_vocal_stem(
        self,
        vocal_tensor: torch.Tensor,
        profile_name: str,
        role: str = "lead",
        return_report: bool = False,
    ) -> torch.Tensor | tuple[torch.Tensor, Dict[str, Any]]:
        tensor = self._prepare_tensor(vocal_tensor).to(self.device)
        diagnostics = self.analyze_vocal_stem(tensor)
        corrected = self._apply_corrective_processing(tensor, diagnostics)
        audio = corrected.detach().to("cpu").numpy().astype(np.float32, copy=False)
        chain = Pedalboard(self._chain_for_profile(profile_name))
        processed = chain.process(audio, self.sample_rate, reset=True)
        processed = np.asarray(processed, dtype=np.float32)
        if processed.ndim == 1:
            processed = processed.reshape(1, -1)
        processed_tensor = torch.from_numpy(np.ascontiguousarray(processed)).to(self.device)
        processed_tensor, phrase_report = self._apply_phrase_rider(processed_tensor, role=role)
        processed_tensor, send_report = self._apply_aux_sends(processed_tensor, role=role, profile_name=profile_name)
        processed = processed_tensor.detach().to("cpu").numpy().astype(np.float32, copy=False)
        profile = get_profile(profile_name)
        vocal_bus_gain_db = float(profile.get("vocal_bus_gain_db", 0.0))
        if vocal_bus_gain_db:
            processed = processed * float(10.0 ** (vocal_bus_gain_db / 20.0))
        pre_rms = float(np.sqrt(np.mean(np.square(audio), axis=None) + 1e-12))
        post_rms = float(np.sqrt(np.mean(np.square(processed), axis=None) + 1e-12))
        if post_rms > 0.0 and pre_rms > 0.0:
            makeup_gain = float(np.clip(pre_rms / post_rms, 0.9, 1.5))
            processed = np.clip(processed * makeup_gain, -1.0, 1.0)
        output_tensor = torch.from_numpy(np.ascontiguousarray(processed)).to(self.device)
        report = {
            "role": role,
            "profile_name": profile_name,
            "diagnostics": diagnostics,
            "phrase_rider": phrase_report,
            "send_report": send_report,
            "serial_chain_stages": [plugin.__class__.__name__ for plugin in self._chain_for_profile(profile_name)],
            "pre_rms": pre_rms,
            "post_rms": post_rms,
        }
        if return_report:
            return output_tensor, report
        return output_tensor


class PedalboardProcessor:
    """
    Apply deterministic mastering moves through pedalboard.
    """

    def __init__(self, sample_rate: int = DEFAULT_SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.device = self._select_device()

    @staticmethod
    def _require_pedalboard() -> None:
        if Pedalboard is None:
            raise RuntimeError(
                "pedalboard is required for mastering but is not installed. "
                "Install the dependencies from echo-sound-lab-core/requirements.txt."
            )

    @staticmethod
    def _select_device() -> torch.device:
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return torch.device("mps")
        return torch.device("cpu")

    def _load_audio(self, audio_path: str | Path) -> tuple[np.ndarray, int]:
        standardized = ensure_standardized_audio(
            audio_path,
            sample_rate=self.sample_rate,
            channels=2,
        )
        waveform, sample_rate = load_audio_tensor(standardized.output_path)
        audio = waveform.detach().cpu().numpy().astype(np.float32, copy=False)
        if audio.ndim == 1:
            audio = audio.reshape(1, -1)
        return audio, int(sample_rate)

    @staticmethod
    def _prepare_audio(audio: np.ndarray) -> np.ndarray:
        audio = np.asarray(audio, dtype=np.float32)
        audio = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
        if audio.ndim == 1:
            audio = audio.reshape(1, -1)
        if audio.shape[0] > audio.shape[1] and audio.shape[1] <= 8:
            audio = audio.T
        return np.ascontiguousarray(audio)

    @staticmethod
    def _prepare_tensor(audio: torch.Tensor) -> torch.Tensor:
        tensor = audio.detach().clone().to(torch.float32)
        if tensor.dim() == 1:
            tensor = tensor.unsqueeze(0)
        if tensor.dim() == 2 and tensor.shape[0] > tensor.shape[1] and tensor.shape[1] <= 8:
            tensor = tensor.transpose(0, 1)
        return tensor.contiguous()

    @staticmethod
    def _match_channels(tensor: torch.Tensor, target_channels: int = 2) -> torch.Tensor:
        if tensor.dim() == 1:
            tensor = tensor.unsqueeze(0)
        if tensor.shape[0] == target_channels:
            return tensor
        if tensor.shape[0] == 1 and target_channels == 2:
            return tensor.repeat(2, 1)
        if target_channels == 1:
            return tensor.mean(dim=0, keepdim=True)
        return tensor[:target_channels]

    @staticmethod
    def _pan_gains(pan: float) -> tuple[float, float]:
        clamped = float(np.clip(pan, -1.0, 1.0))
        angle = (clamped + 1.0) * (np.pi / 4.0)
        left = float(np.cos(angle))
        right = float(np.sin(angle))
        return left, right

    def apply_mix_state(
        self,
        stems_dict: Dict[str, torch.Tensor],
        mix_state: Dict[str, Any] | None,
    ) -> tuple[Dict[str, torch.Tensor], Dict[str, Any]]:
        resolved_mix_state = dict(mix_state or {})
        stem_keys = tuple(stems_dict.keys())
        solo_active = any(bool((resolved_mix_state.get(key) or {}).get("solo")) for key in stem_keys)
        applied: Dict[str, torch.Tensor] = {}
        report: Dict[str, Any] = {
            "solo_active": solo_active,
            "stems": {},
        }

        for stem_name, stem_tensor in stems_dict.items():
            stem_state = dict(resolved_mix_state.get(stem_name) or {})
            is_muted = bool(stem_state.get("mute") or stem_state.get("muted"))
            is_solo = bool(stem_state.get("solo"))
            volume_db = float(stem_state.get("volume_db", stem_state.get("gain_db", stem_state.get("gain", 0.0))))
            if "gain" in stem_state and "volume_db" not in stem_state and "gain_db" not in stem_state:
                gain_value = float(stem_state.get("gain", 1.0))
                volume_db = float(-60.0 if gain_value <= 0.0 else 20.0 * np.log10(max(gain_value, 1e-6)))
            pan = float(stem_state.get("pan", 0.0))

            tensor = self._match_channels(self._prepare_tensor(stem_tensor).to(self.device), 2)
            if solo_active and not is_solo:
                tensor = torch.zeros_like(tensor)
            elif is_muted:
                tensor = torch.zeros_like(tensor)
            else:
                gain = float(10.0 ** (volume_db / 20.0))
                left_gain, right_gain = self._pan_gains(pan)
                if tensor.shape[0] < 2:
                    tensor = self._match_channels(tensor, 2)
                tensor = tensor.clone()
                tensor[0] *= gain * left_gain
                tensor[1] *= gain * right_gain

            applied[stem_name] = tensor
            report["stems"][stem_name] = {
                "volume_db": volume_db,
                "pan": float(np.clip(pan, -1.0, 1.0)),
                "mute": is_muted,
                "solo": is_solo,
                "solo_active": solo_active,
            }

        report["solo_stems"] = [stem_name for stem_name in stem_keys if bool((resolved_mix_state.get(stem_name) or {}).get("solo"))]
        report["muted_stems"] = [stem_name for stem_name in stem_keys if bool((resolved_mix_state.get(stem_name) or {}).get("mute") or (resolved_mix_state.get(stem_name) or {}).get("muted"))]
        return applied, report

    @staticmethod
    def _pad_to_length(tensor: torch.Tensor, length: int) -> torch.Tensor:
        if tensor.shape[-1] >= length:
            return tensor[..., :length]
        pad_amount = length - tensor.shape[-1]
        return F.pad(tensor, (0, pad_amount))

    @staticmethod
    def _frame_rms(mix_tensor: torch.Tensor, frame_size: int, hop_size: int) -> torch.Tensor:
        mono = mix_tensor.mean(dim=0)
        if mono.shape[0] < frame_size:
            mono = F.pad(mono, (0, frame_size - mono.shape[0]))
        frame_count = max(1, 1 + max(0, (mono.shape[0] - frame_size) // hop_size))
        usable_samples = frame_size + max(0, frame_count - 1) * hop_size
        if usable_samples > mono.shape[0]:
            mono = F.pad(mono, (0, usable_samples - mono.shape[0]))
        frames = mono.unfold(0, frame_size, hop_size)
        return torch.sqrt(torch.mean(frames.pow(2), dim=1) + 1e-12)

    def _align_track_from_manifest(
        self,
        track_tensor: torch.Tensor,
        *,
        start_timestamp_ms: int,
        trim_start_ms: int,
        trim_end_ms: int | None,
        sample_rate: int,
    ) -> torch.Tensor:
        tensor = self._match_channels(self._prepare_tensor(track_tensor).to(self.device), 2)
        trim_start_samples = max(0, int(round((trim_start_ms / 1000.0) * sample_rate)))
        trim_end_samples = None if trim_end_ms is None else max(trim_start_samples, int(round((trim_end_ms / 1000.0) * sample_rate)))
        trimmed = tensor[..., trim_start_samples:trim_end_samples]
        start_samples = max(0, int(round((start_timestamp_ms / 1000.0) * sample_rate)))
        if start_samples > 0:
            trimmed = F.pad(trimmed, (start_samples, 0))
        return trimmed

    def _resolve_manifest_mix_inputs(
        self,
        session_manifest: SessionManifest | Dict[str, Any],
        track_tensors: Dict[str, torch.Tensor],
        sample_rate: int,
    ) -> tuple[torch.Tensor, Dict[str, torch.Tensor], Dict[str, Any]]:
        manifest = session_manifest if isinstance(session_manifest, SessionManifest) else SessionManifest.model_validate(session_manifest)
        instrumental_parts: list[torch.Tensor] = []
        primary_vocal_parts: list[torch.Tensor] = []
        support_role_parts: Dict[str, list[torch.Tensor]] = {}
        placement_report: list[Dict[str, Any]] = []

        for track in manifest.tracks:
            track_tensor = track_tensors.get(track.track_id)
            if track_tensor is None:
                raise ValueError(f"Missing tensor for manifest track {track.track_id}")
            placed = self._align_track_from_manifest(
                track_tensor,
                start_timestamp_ms=track.start_timestamp_ms,
                trim_start_ms=track.trim_start_ms,
                trim_end_ms=track.trim_end_ms,
                sample_rate=sample_rate,
            )
            placement_report.append(
                {
                    "track_id": track.track_id,
                    "role": track.role,
                    "start_timestamp_ms": track.start_timestamp_ms,
                    "trim_start_ms": track.trim_start_ms,
                    "trim_end_ms": track.trim_end_ms,
                    "placed_frames": int(placed.shape[-1]),
                }
            )
            if track.role == "instrumental":
                instrumental_parts.append(placed)
            elif not track.printed_effect:
                if track.role in PRIMARY_VOCAL_ROLES:
                    primary_vocal_parts.append(placed)
                elif track.role in SUPPORT_VOCAL_ROLES:
                    support_role_parts.setdefault(track.role, []).append(placed)
                else:
                    primary_vocal_parts.append(placed)

        if not instrumental_parts:
            raise ValueError("Manifest did not provide an instrumental track tensor")
        all_vocal_parts = list(primary_vocal_parts) + [tensor for parts in support_role_parts.values() for tensor in parts]
        if not all_vocal_parts:
            raise ValueError("Manifest did not provide any vocal track tensors")

        max_length = max(
            [tensor.shape[-1] for tensor in all_vocal_parts] + [tensor.shape[-1] for tensor in instrumental_parts]
        )
        aligned_instrumentals = [self._pad_to_length(tensor, max_length) for tensor in instrumental_parts]
        aligned_primary = [self._pad_to_length(tensor, max_length) for tensor in primary_vocal_parts]
        if aligned_primary:
            vocal_tensor = torch.stack(aligned_primary, dim=0).sum(dim=0)
        else:
            vocal_tensor = self._pad_to_length(all_vocal_parts[0], max_length)
        instrumental_tensor = torch.stack(aligned_instrumentals, dim=0).sum(dim=0)
        resolved_stems: Dict[str, torch.Tensor] = {"other": instrumental_tensor}
        support_role_counts: Dict[str, int] = {}
        for role, tensors in support_role_parts.items():
            aligned = [self._pad_to_length(tensor, max_length) for tensor in tensors]
            resolved_stems[f"vocal_support_{role}"] = torch.stack(aligned, dim=0).sum(dim=0)
            support_role_counts[role] = len(tensors)
        return vocal_tensor, resolved_stems, {
            "manifest_hash": manifest.manifest_hash,
            "track_count": len(manifest.tracks),
            "placements": placement_report,
            "primary_vocal_count": len(primary_vocal_parts),
            "support_role_counts": support_role_counts,
        }

    @staticmethod
    def _tensor_loudness_lufs(tensor: torch.Tensor, sample_rate: int) -> float:
        audio = tensor.detach().to("cpu").numpy().astype(np.float32, copy=False)
        if audio.ndim == 1:
            audio = audio.reshape(-1, 1)
        elif audio.ndim == 2 and audio.shape[0] <= 8 and audio.shape[1] > audio.shape[0]:
            audio = audio.T
        meter = pyln.Meter(sample_rate)
        return float(meter.integrated_loudness(audio))

    def _lowpass_instrumental(self, stem: torch.Tensor, cutoff_hz: float) -> torch.Tensor:
        if LowpassFilter is None or Pedalboard is None:
            return stem
        tensor = self._prepare_tensor(stem).to(self.device)
        audio = tensor.detach().to("cpu").numpy().astype(np.float32, copy=False)
        filtered = Pedalboard([LowpassFilter(cutoff_frequency_hz=float(cutoff_hz))]).process(
            audio,
            self.sample_rate,
            reset=True,
        )
        filtered = np.asarray(filtered, dtype=np.float32)
        if filtered.ndim == 1:
            filtered = filtered.reshape(1, -1)
        return torch.from_numpy(np.ascontiguousarray(filtered)).to(self.device)

    def _apply_vocal_sidechain_pocket(
        self,
        instrumental_mix: torch.Tensor,
        vocal_tensor: torch.Tensor,
        sample_rate: int,
        profile_targets: Dict[str, Any],
    ) -> tuple[torch.Tensor, Dict[str, Any]]:
        if not bool(profile_targets.get("enable_vocal_sidechain", True)):
            return instrumental_mix, {"enabled": False, "reason": "disabled"}

        threshold = float(profile_targets.get("sidechain_vocal_threshold_rms", 0.035))
        dip_db = float(np.clip(float(profile_targets.get("sidechain_dip_db", -1.5)), -3.0, 0.0))
        full_band_dip_db = float(np.clip(float(profile_targets.get("sidechain_full_band_db", 0.0)), 0.0, 6.0))
        low_hz = float(np.clip(float(profile_targets.get("sidechain_low_hz", 2000.0)), 500.0, 8000.0))
        high_hz = float(np.clip(float(profile_targets.get("sidechain_high_hz", 4000.0)), low_hz + 100.0, 12000.0))
        if instrumental_mix.numel() == 0 or vocal_tensor.numel() == 0:
            return instrumental_mix, {"enabled": False, "reason": "empty_tensor"}

        try:
            device = instrumental_mix.device
            vocal_mono = vocal_tensor.to(device).mean(dim=0, keepdim=True).abs()
            frame_size = max(256, int(sample_rate * float(profile_targets.get("sidechain_frame_ms", 20.0)) / 1000.0))
            frame_size = min(frame_size, max(256, vocal_mono.shape[-1]))
            envelope = F.avg_pool1d(vocal_mono.pow(2), kernel_size=frame_size, stride=1, padding=frame_size // 2)
            envelope = torch.sqrt(torch.clamp(envelope[..., : vocal_mono.shape[-1]], min=1e-12))
            over = torch.clamp((envelope - threshold) / max(threshold, 1e-6), 0.0, 1.0)
            attack_release = int(max(8, sample_rate * float(profile_targets.get("sidechain_release_ms", 90.0)) / 1000.0))
            attack_release = min(attack_release, max(8, over.shape[-1]))
            control = F.avg_pool1d(over, kernel_size=attack_release, stride=1, padding=attack_release // 2)
            control = torch.clamp(control[..., : instrumental_mix.shape[-1]], 0.0, 1.0)
            if float(control.max().detach().to("cpu").item()) <= 0.0:
                return instrumental_mix, {
                    "enabled": True,
                    "active": False,
                    "threshold_rms": threshold,
                    "dip_db": dip_db,
                    "full_band_dip_db": full_band_dip_db,
                    "band_hz": [low_hz, high_hz],
                }

            if full_band_dip_db > 0.0:
                full_band_gain = 10.0 ** ((-full_band_dip_db * control) / 20.0)
                instrumental_mix = instrumental_mix * full_band_gain

            # MPS currently emits unsafe output-resize warnings for these long FFTs.
            fft_input = instrumental_mix.detach().to("cpu")
            spectrum = torch.fft.rfft(fft_input, dim=-1)
            freqs = torch.fft.rfftfreq(instrumental_mix.shape[-1], d=1.0 / float(sample_rate))
            mask = ((freqs >= low_hz) & (freqs <= high_hz)).to(spectrum.dtype).reshape(1, -1)
            band = torch.fft.irfft(spectrum * mask, n=instrumental_mix.shape[-1], dim=-1).to(device)
            dip_gain = 10.0 ** (dip_db / 20.0)
            dynamic_reduction = (1.0 - dip_gain) * control
            ducked = instrumental_mix - (band * dynamic_reduction)
            return ducked.to(device), {
                    "enabled": True,
                    "active": True,
                    "threshold_rms": threshold,
                    "dip_db": dip_db,
                    "full_band_dip_db": full_band_dip_db,
                    "band_hz": [low_hz, high_hz],
                    "max_control": float(control.max().detach().to("cpu").item()),
                }
        except Exception as exc:
            return instrumental_mix, {"enabled": False, "reason": f"sidechain_failed:{exc}"}

    def _duck_support_vocals(
        self,
        lead_tensor: torch.Tensor,
        support_stems: Dict[str, torch.Tensor],
        sample_rate: int,
        profile_targets: Dict[str, Any],
    ) -> tuple[torch.Tensor, Dict[str, Any]]:
        if not support_stems:
            return torch.zeros_like(lead_tensor), {"enabled": False, "reason": "no_support_stems", "roles": {}}

        threshold = float(profile_targets.get("support_duck_threshold_rms", profile_targets.get("active_vocal_threshold_rms", 0.003)))
        default_duck_db = float(profile_targets.get("support_duck_db", -3.0))
        adlib_duck_db = float(profile_targets.get("adlib_duck_db", -4.5))
        throw_duck_db = float(profile_targets.get("throw_duck_db", -5.0))
        attack_release = int(max(8, sample_rate * float(profile_targets.get("support_duck_release_ms", 120.0)) / 1000.0))
        attack_release = min(attack_release, max(8, lead_tensor.shape[-1]))

        lead_mono = lead_tensor.mean(dim=0, keepdim=True).abs()
        frame_size = max(256, int(sample_rate * float(profile_targets.get("support_duck_frame_ms", 12.0)) / 1000.0))
        frame_size = min(frame_size, max(256, lead_mono.shape[-1]))
        envelope = F.avg_pool1d(lead_mono.pow(2), kernel_size=frame_size, stride=1, padding=frame_size // 2)
        envelope = torch.sqrt(torch.clamp(envelope[..., : lead_mono.shape[-1]], min=1e-12))
        over = torch.clamp((envelope - threshold) / max(threshold, 1e-6), 0.0, 1.0)
        control = F.avg_pool1d(over, kernel_size=attack_release, stride=1, padding=attack_release // 2)
        control = torch.clamp(control[..., : lead_tensor.shape[-1]], 0.0, 1.0)

        combined = torch.zeros_like(lead_tensor)
        role_report: Dict[str, Any] = {}
        for role_name, stem in support_stems.items():
            duck_db = default_duck_db
            if role_name.endswith("adlib"):
                duck_db = adlib_duck_db
            elif role_name.endswith("throw"):
                duck_db = throw_duck_db
            gain_floor = float(10.0 ** (duck_db / 20.0))
            gain_curve = 1.0 - ((1.0 - gain_floor) * control)
            ducked = stem * gain_curve
            combined = combined + ducked
            role_report[role_name] = {
                "duck_db": duck_db,
                "max_control": float(control.max().detach().to("cpu").item()),
            }
        return combined, {"enabled": True, "threshold_rms": threshold, "roles": role_report}

    def _apply_section_vocal_targets(
        self,
        vocal_tensor: torch.Tensor,
        instrumental_mix: torch.Tensor,
        sample_rate: int,
        profile_targets: Dict[str, Any],
        max_vocal_gain_db: float,
    ) -> tuple[torch.Tensor, Dict[str, Any]]:
        frame_size = max(512, int(sample_rate * 0.05))
        hop_size = max(256, frame_size // 2)
        vocal_frame_rms = self._frame_rms(vocal_tensor, frame_size, hop_size)
        instrumental_frame_rms = self._frame_rms(instrumental_mix, frame_size, hop_size)
        active_threshold = float(profile_targets.get("active_vocal_threshold_rms", 0.003))
        active_mask = vocal_frame_rms > active_threshold
        target_ratio = float(
            profile_targets.get(
                "target_vocal_to_beat_rms_ratio",
                profile_targets.get("vocal_to_instrumental_rms_ratio", 1.0),
            )
        )
        whole_track_ratio = float(
            torch.sqrt(torch.mean(vocal_tensor.pow(2))).item()
            / max(float(torch.sqrt(torch.mean(instrumental_mix.pow(2))).item()), 1e-9)
        )
        section_targets = profile_targets.get("section_vocal_targets", []) or []
        if not section_targets:
            if bool(torch.any(active_mask).item()):
                active_ratios = vocal_frame_rms[active_mask] / torch.clamp(instrumental_frame_rms[active_mask], min=1e-9)
                current_ratio = float(torch.median(active_ratios).item())
            else:
                current_ratio = whole_track_ratio
            vocal_gain_db = float(20.0 * np.log10(max(target_ratio, 1e-9) / max(current_ratio, 1e-9)))
            vocal_gain_db = float(np.clip(vocal_gain_db, -float(max_vocal_gain_db), float(max_vocal_gain_db)))
            adjusted = vocal_tensor * float(10.0 ** (vocal_gain_db / 20.0))
            return adjusted, {
                "mode": "global",
                "enabled": False,
                "section_count": 0,
                "target_ratio": target_ratio,
                "current_ratio": current_ratio,
                "whole_track_ratio": whole_track_ratio,
                "applied_gain_db": vocal_gain_db,
                "sections": [],
            }

        frame_centers_seconds = (
            (torch.arange(vocal_frame_rms.shape[0], device=vocal_frame_rms.device, dtype=torch.float32) * hop_size)
            + (frame_size * 0.5)
        ) / float(sample_rate)
        section_target_ratios = torch.full_like(vocal_frame_rms, float(target_ratio))
        section_min_gain_db = torch.full_like(vocal_frame_rms, -float(max_vocal_gain_db))
        section_max_gain_db = torch.full_like(vocal_frame_rms, float(max_vocal_gain_db))
        section_labels = np.full(vocal_frame_rms.shape[0], "default", dtype=object)

        for section in section_targets:
            start_seconds = float(section.get("start_seconds", 0.0))
            end_seconds = float(section.get("end_seconds", start_seconds))
            if end_seconds <= start_seconds:
                continue
            mask = (frame_centers_seconds >= start_seconds) & (frame_centers_seconds < end_seconds)
            if not bool(torch.any(mask).item()):
                continue
            section_target_ratios = torch.where(
                mask,
                torch.full_like(section_target_ratios, float(section.get("target_ratio", target_ratio))),
                section_target_ratios,
            )
            section_min_gain_db = torch.where(
                mask,
                torch.full_like(section_min_gain_db, float(section.get("min_gain_db", -max_vocal_gain_db))),
                section_min_gain_db,
            )
            section_max_gain_db = torch.where(
                mask,
                torch.full_like(section_max_gain_db, float(section.get("max_gain_db", max_vocal_gain_db))),
                section_max_gain_db,
            )
            section_labels[mask.detach().to("cpu").numpy()] = str(section.get("role", "section"))

        current_frame_ratios = vocal_frame_rms / torch.clamp(instrumental_frame_rms, min=1e-9)
        target_gain_db = 20.0 * torch.log10(torch.clamp(section_target_ratios, min=1e-9) / torch.clamp(current_frame_ratios, min=1e-9))
        target_gain_db = torch.minimum(target_gain_db, section_max_gain_db)
        target_gain_db = torch.maximum(target_gain_db, section_min_gain_db)
        frame_gain_db = torch.where(active_mask, target_gain_db, torch.zeros_like(target_gain_db))

        smoothing_frames = max(
            1,
            int(round(float(profile_targets.get("sidechain_release_ms", 130.0)) / 1000.0 * sample_rate / hop_size)),
        )
        smoothed_gain_db = torch.from_numpy(
            uniform_filter1d(frame_gain_db.detach().to("cpu").numpy(), size=smoothing_frames, mode="nearest").astype(np.float32, copy=False)
        ).to(vocal_tensor.device)

        frame_positions = np.clip(
            np.round(np.arange(smoothed_gain_db.shape[0], dtype=np.float64) * hop_size + (frame_size * 0.5)).astype(np.int64),
            0,
            max(vocal_tensor.shape[-1] - 1, 0),
        )
        sample_positions = np.arange(vocal_tensor.shape[-1], dtype=np.float64)
        gain_db_curve = np.interp(sample_positions, frame_positions.astype(np.float64), smoothed_gain_db.detach().to("cpu").numpy())
        gain_curve = torch.from_numpy(np.power(10.0, gain_db_curve / 20.0).astype(np.float32, copy=False)).to(vocal_tensor.device)
        adjusted_vocals = vocal_tensor * gain_curve.unsqueeze(0)

        adjusted_vocal_frame_rms = self._frame_rms(adjusted_vocals, frame_size, hop_size)
        adjusted_active_mask = adjusted_vocal_frame_rms > active_threshold
        if bool(torch.any(adjusted_active_mask).item()):
            adjusted_ratios = adjusted_vocal_frame_rms[adjusted_active_mask] / torch.clamp(instrumental_frame_rms[adjusted_active_mask], min=1e-9)
            current_ratio = float(torch.median(adjusted_ratios).item())
            applied_gain_db = float(torch.median(smoothed_gain_db[adjusted_active_mask]).item())
        else:
            current_ratio = whole_track_ratio
            applied_gain_db = 0.0

        section_reports: list[Dict[str, Any]] = []
        smoothed_gain_np = smoothed_gain_db.detach().to("cpu").numpy()
        current_ratio_np = current_frame_ratios.detach().to("cpu").numpy()
        target_ratio_np = section_target_ratios.detach().to("cpu").numpy()
        active_np = active_mask.detach().to("cpu").numpy()
        for label in dict.fromkeys(section_labels.tolist()):
            label_mask = (section_labels == label) & active_np
            if not np.any(label_mask):
                continue
            section_reports.append(
                {
                    "role": str(label),
                    "frame_count": int(np.count_nonzero(label_mask)),
                    "target_ratio": float(np.median(target_ratio_np[label_mask])),
                    "current_ratio_before": float(np.median(current_ratio_np[label_mask])),
                    "applied_gain_db": float(np.median(smoothed_gain_np[label_mask])),
                }
            )

        return adjusted_vocals, {
            "mode": "section",
            "enabled": True,
            "section_count": len(section_reports),
            "target_ratio": target_ratio,
            "current_ratio": current_ratio,
            "whole_track_ratio": whole_track_ratio,
            "applied_gain_db": applied_gain_db,
            "sections": section_reports,
        }

    def apply_mastering_chain(
        self,
        audio_path: str | Path | torch.Tensor,
        profile_targets: Dict[str, Any],
        output_path: str | Path,
        override_bounds: bool = False,
        sample_rate: int | None = None,
        clip_output: bool = True,
        output_codec: str | None = None,
    ) -> Dict[str, Any]:
        self._require_pedalboard()
        bounded = ActionAuthority.enforce_bounds(profile_targets, override_bounds=override_bounds)
        warning_flag = list(bounded.pop("warning_flag", []))

        if isinstance(audio_path, torch.Tensor):
            if sample_rate is None:
                sample_rate = int(bounded.get("sample_rate", self.sample_rate))
            audio = self._prepare_tensor(audio_path).to(self.device).detach().to("cpu").numpy().astype(np.float32, copy=False)
            sample_rate = int(sample_rate)
        else:
            audio, sample_rate = self._load_audio(audio_path)
            audio = self._prepare_audio(audio)

        low_end_boost_db = float(bounded.get("low_end_boost_db", 0.0))
        high_shelf_db = float(bounded.get("high_shelf_db", 0.0))
        compressor_ratio = float(bounded.get("compressor_ratio", 2.5))
        compressor_threshold_db = float(bounded.get("compressor_threshold_db", -18.0))
        limiter_threshold = float(bounded.get("limiter_threshold", -1.0))
        makeup_gain_db = float(bounded.get("makeup_gain_db", 0.0))
        highpass_hz = float(bounded.get("highpass_cutoff_hz", 28.0))

        chain = Pedalboard(
            [
                HighpassFilter(cutoff_frequency_hz=max(20.0, min(highpass_hz, 80.0))),
                LowShelfFilter(cutoff_frequency_hz=110.0, gain_db=low_end_boost_db, q=0.707),
                Compressor(
                    threshold_db=compressor_threshold_db,
                    ratio=compressor_ratio,
                    attack_ms=float(bounded.get("compressor_attack_ms", 10.0)),
                    release_ms=float(bounded.get("compressor_release_ms", 120.0)),
                ),
                Gain(gain_db=makeup_gain_db),
                HighShelfFilter(
                    cutoff_frequency_hz=float(bounded.get("master_high_shelf_hz", 11000.0)),
                    gain_db=high_shelf_db,
                    q=0.707,
                ),
                Limiter(threshold_db=limiter_threshold),
            ]
        )

        processed = chain.process(audio, sample_rate, reset=True)
        processed = np.asarray(processed, dtype=np.float32)
        if processed.ndim == 1:
            processed = processed.reshape(1, -1)
        transient_expansion_db = float(bounded.get("transient_expansion_db", 0.0))
        if transient_expansion_db > 0.0 and processed.size:
            power = np.mean(np.square(processed), axis=0)
            fast = np.sqrt(uniform_filter1d(power, size=max(1, int(sample_rate * 0.003))) + 1e-12)
            slow = np.sqrt(uniform_filter1d(power, size=max(1, int(sample_rate * 0.080))) + 1e-12)
            transient_db = 20.0 * np.log10((fast + 1e-9) / (slow + 1e-9))
            control = np.clip((transient_db - 1.0) / 8.0, 0.0, 1.0)
            processed *= np.power(10.0, (transient_expansion_db * control) / 20.0)[None, :]
        target_lufs = bounded.get("target_lufs")
        loudness_correction_db = 0.0
        if target_lufs is not None and processed.size:
            meter_audio = processed.T if processed.shape[0] <= 8 else processed
            measured_lufs = float(pyln.Meter(sample_rate).integrated_loudness(meter_audio))
            if np.isfinite(measured_lufs):
                loudness_correction_db = float(np.clip(float(target_lufs) - measured_lufs, -12.0, 12.0))
                processed *= float(10.0 ** (loudness_correction_db / 20.0))
        peak_ceiling_db = float(bounded.get("max_true_peak", -1.0)) - float(bounded.get("true_peak_guard_db", 0.0))
        peak_ceiling = float(10.0 ** (peak_ceiling_db / 20.0))
        peak_level = float(np.max(np.abs(processed))) if processed.size else 0.0
        if peak_level > 0.0 and peak_level > peak_ceiling:
            processed = processed * (peak_ceiling / peak_level)
        if clip_output:
            processed = np.clip(processed, -1.0, 1.0)

        final_path = Path(output_path)
        if final_path.suffix.lower() != ".wav":
            final_path = final_path.with_suffix(".wav")

        output_tensor = torch.from_numpy(processed.copy()).to(self.device)
        output_tensor = output_tensor.to("cpu")
        save_audio_tensor_as_wav(output_tensor, sample_rate, final_path, codec=output_codec)
        return {
            "output_path": final_path,
            "warning_flag": warning_flag,
            "applied_profile": bounded,
            "clip_output": clip_output,
            "output_codec": output_codec,
            "loudness_correction_db": loudness_correction_db,
        }

    def sum_and_master(
        self,
        processed_vocal: torch.Tensor,
        instrumental_stems: Dict[str, torch.Tensor],
        profile_targets: Dict[str, Any],
        output_path: str | Path | None = None,
        override_bounds: bool = False,
        sample_rate: int | None = None,
        clip_output: bool = True,
        output_codec: str | None = None,
        max_vocal_gain_db: float = 6.0,
        mix_state: Dict[str, Any] | None = None,
        session_manifest: SessionManifest | Dict[str, Any] | None = None,
        track_tensors: Dict[str, torch.Tensor] | None = None,
    ) -> Dict[str, Any]:
        profile_name = str(profile_targets.get("profile_name", "") or profile_targets.get("engineer_style", ""))
        profile = get_profile(profile_name)
        merged_profile = {**profile, **profile_targets}
        bounded_profile = ActionAuthority.enforce_bounds(merged_profile, override_bounds=override_bounds)
        warning_flag = list(bounded_profile.pop("warning_flag", []))

        if sample_rate is None:
            sample_rate = int(bounded_profile.get("sample_rate", self.sample_rate))
        sample_rate = int(sample_rate)

        manifest_report: Dict[str, Any] | None = None
        if session_manifest is not None:
            if not track_tensors:
                raise ValueError("track_tensors are required when session_manifest is provided")
            processed_vocal, instrumental_stems, manifest_report = self._resolve_manifest_mix_inputs(
                session_manifest,
                track_tensors,
                sample_rate,
            )

        stem_inputs: Dict[str, torch.Tensor] = {"vocals": processed_vocal}
        for stem_name, stem_tensor in (instrumental_stems or {}).items():
            stem_inputs[stem_name] = stem_tensor

        mixed_stems, mix_report = self.apply_mix_state(stem_inputs, mix_state)
        vocal_tensor = mixed_stems.get("vocals")
        if vocal_tensor is None:
            raise ValueError("Processed vocal stem is required for summing.")
        vocal_tensor = self._match_channels(self._prepare_tensor(vocal_tensor).to(self.device), 2)
        support_stems = {
            stem_name: self._match_channels(self._prepare_tensor(stem_tensor).to(self.device), 2)
            for stem_name, stem_tensor in mixed_stems.items()
            if stem_name.startswith("vocal_support_")
        }
        support_tensor, support_report = self._duck_support_vocals(
            vocal_tensor,
            support_stems,
            sample_rate,
            bounded_profile,
        )
        if support_stems:
            vocal_tensor = vocal_tensor + support_tensor

        instrumental_order = ("drums", "bass", "other")
        instrumental_mix_parts: list[torch.Tensor] = []
        for stem_name in instrumental_order:
            stem_tensor = mixed_stems.get(stem_name)
            if stem_tensor is None:
                continue
            if bounded_profile.get("instrumental_lowpass_hz"):
                stem_tensor = self._lowpass_instrumental(stem_tensor, float(bounded_profile["instrumental_lowpass_hz"]))
            instrumental_mix_parts.append(stem_tensor)

        if not instrumental_mix_parts:
            raise ValueError("No instrumental stems were provided for summing.")

        min_length = min([vocal_tensor.shape[-1], *[tensor.shape[-1] for tensor in instrumental_mix_parts]])
        vocal_tensor = self._pad_to_length(vocal_tensor, min_length)
        instrumental_mix_parts = [self._pad_to_length(tensor, min_length) for tensor in instrumental_mix_parts]
        instrumental_mix = torch.stack(instrumental_mix_parts, dim=0).sum(dim=0).to(self.device)
        instrumental_mix, sidechain_report = self._apply_vocal_sidechain_pocket(
            instrumental_mix,
            vocal_tensor,
            sample_rate,
            bounded_profile,
        )

        target_ratio = float(
            bounded_profile.get(
                "target_vocal_to_beat_rms_ratio",
                bounded_profile.get("vocal_to_instrumental_rms_ratio", 1.0),
            )
        )
        vocal_tensor, vocal_target_report = self._apply_section_vocal_targets(
            vocal_tensor,
            instrumental_mix,
            sample_rate,
            bounded_profile,
            max_vocal_gain_db,
        )
        current_ratio = float(vocal_target_report["current_ratio"])
        whole_track_ratio = float(vocal_target_report["whole_track_ratio"])
        vocal_gain_db = float(vocal_target_report["applied_gain_db"])
        instrumental_gain_db = float(bounded_profile.get("instrumental_gain_db", 0.0))
        instrumental_gain = 10.0 ** (instrumental_gain_db / 20.0)

        print(
            f"[RMS Pocket] target_ratio={target_ratio:.3f} active_ratio={current_ratio:.3f} "
            f"whole_track_ratio={whole_track_ratio:.3f} "
            f"vocal_gain_db={vocal_gain_db:.2f} instrumental_gain_db={instrumental_gain_db:.2f}"
        )

        summed = vocal_tensor + (instrumental_mix * instrumental_gain)
        reference_lufs = float(
            bounded_profile.get(
                "reference_lufs",
                bounded_profile.get("baseline_lufs", bounded_profile.get("target_lufs", 0.0)),
            )
        )
        summed_lufs = self._tensor_loudness_lufs(summed, sample_rate)
        summing_makeup_gain_db = float(np.clip(reference_lufs - summed_lufs, -12.0, 12.0))
        summing_makeup_trim_db = float(bounded_profile.get("summing_makeup_trim_db", 0.0))
        final_summing_makeup_db = summing_makeup_gain_db + summing_makeup_trim_db
        summing_makeup_gain = 10.0 ** (final_summing_makeup_db / 20.0)
        summed = torch.clamp(summed * summing_makeup_gain, -1.0, 1.0).to(self.device)
        for section in bounded_profile.get("section_gain_automation", []):
            start = max(0, int(round(float(section.get("start_seconds", 0.0)) * sample_rate)))
            end = min(summed.shape[-1], int(round(float(section.get("end_seconds", 0.0)) * sample_rate)))
            if end <= start:
                continue
            gain = float(10.0 ** (float(section.get("gain_db", 0.0)) / 20.0))
            fade_samples = min(end - start, int(round(float(section.get("fade_seconds", 0.0)) * sample_rate)))
            if fade_samples > 0:
                ramp = torch.linspace(1.0, gain, fade_samples, device=summed.device, dtype=summed.dtype)
                summed[:, start : start + fade_samples] *= ramp.unsqueeze(0)
                summed[:, start + fade_samples : end] *= gain
            else:
                summed[:, start:end] *= gain
        final_output = output_path or Path.cwd() / "echo-sound-lab-summed-master.wav"

        master_result = self.apply_mastering_chain(
            summed,
            bounded_profile,
            final_output,
            override_bounds=override_bounds,
            sample_rate=sample_rate,
            clip_output=clip_output,
            output_codec=output_codec,
        )
        master_result["warning_flag"] = list(master_result.get("warning_flag", [])) + warning_flag
        master_result["target_vocal_to_instrumental_rms_ratio"] = target_ratio
        master_result["target_vocal_to_beat_rms_ratio"] = target_ratio
        master_result["current_vocal_to_instrumental_rms_ratio"] = current_ratio
        master_result["whole_track_vocal_to_instrumental_rms_ratio"] = whole_track_ratio
        master_result["applied_vocal_gain_db"] = vocal_gain_db
        master_result["summing_makeup_gain_db"] = summing_makeup_gain_db
        master_result["summing_makeup_trim_db"] = summing_makeup_trim_db
        master_result["final_summing_makeup_db"] = final_summing_makeup_db
        master_result["summed_lufs_before_compensation"] = summed_lufs
        master_result["reference_lufs"] = reference_lufs
        master_result["sidechain_report"] = sidechain_report
        master_result["section_vocal_report"] = vocal_target_report
        master_result["support_duck_report"] = support_report
        master_result["mix_report"] = mix_report
        master_result["mix_state"] = mix_state or {}
        if manifest_report is not None:
            master_result["manifest_report"] = manifest_report
        return master_result
