#pragma once

#include <cstddef>

#include <cmath>
#include <vector>

namespace EchoSoundLab::DSP {

/**
 * @brief True Peak Limiter
 * Prevents clipping with look-ahead detection and fast attack
 */
class TruePeakLimiter {
public:
  /**
   * @param sample_rate Sample rate in Hz
   * @param look_ahead_ms Look-ahead time in milliseconds (typically 5-10ms)
   */
  TruePeakLimiter(float sample_rate, float look_ahead_ms = 5.0f);

  /**
   * @brief Set limiter parameters
   * @param threshold_dbfs Threshold in dBFS (typically -0.3)
   * @param attack_ms Attack time in milliseconds (should be <1ms for true peak)
   * @param release_ms Release time in milliseconds (typically 50-100)
   */
  void SetParameters(float threshold_dbfs, float attack_ms, float release_ms);

  /**
   * @brief Process audio block through limiter
   * @param audio Input/output audio samples
   * @param num_samples Number of samples to process
   */
  void ProcessBlock(float* audio, size_t num_samples);

  /**
   * @brief Process a stereo pair with linked gain reduction.
   * Detection uses the louder of the two channels and the same gain is applied
   * to both, so limiting never shifts the stereo image. Running two
   * independent limiters would pull the image toward whichever channel is
   * being reduced less.
   * @param left Left channel (in/out)
   * @param right Right channel (in/out)
   * @param num_samples Samples per channel
   */
  void ProcessStereo(float* left, float* right, size_t num_samples);

  /**
   * @brief Reset limiter state
   */
  void Reset();

  /**
   * @brief Oversampling factor used for true-peak detection.
   *
   * ITU-R BS.1770-4 specifies a minimum of 4x for material at 48 kHz or below.
   * The reconstructed analogue waveform between two PCM samples can exceed both
   * of them; a detector that looks only at the stored samples cannot see that
   * peak and cannot limit it.
   */
  static constexpr int kOversampleFactor = 4;

  /**
   * @brief Oversampling factor and length of the refinement stage.
   *
   * BS.1770-4's 4x/12-tap filter is a MINIMUM. Measured against exact sinc
   * reconstruction, it under-reads badly on dense broadband material, and the
   * earlier 32-tap Blackman-Harris refinement was not enough either: at the
   * worst spot in a full-scale noise render it read -1.00 dBFS where the
   * reconstructed waveform reached +0.04, and where the independent BS.1770
   * meter read -0.80. A detector that reads BELOW the meter judging the
   * delivery cannot hold a ceiling, because the limiter stops reducing while
   * the meter still sees an overshoot.
   *
   * 64 taps at 16 sub-sample positions, Lanczos-windowed, reads -0.43 on that
   * same spot: comfortably more conservative than the meter rather than less.
   * The window matters as much as the length -- Blackman-Harris has a wide
   * main lobe that smooths peaks away, which is exactly the wrong property for
   * a detector whose errors must land on the safe side.
   */
  static constexpr int kRefineFactor = 16;
  static constexpr int kRefineTaps = 128;

  /** @brief Taps per polyphase branch of the interpolation filter. */
  static constexpr int kTapsPerPhase = 12;

  /**
   * @brief Group delay of the interpolation filter, in samples.
   *
   * The dominant tap of the BS.1770-4 branches sits at this index, so a peak
   * reported when sample i has just been fed belongs to sample i - this. Gain
   * and detection are aligned through it; without that alignment the reduction
   * arrives a few samples late and the peak escapes.
   */
  static constexpr int kDetectorDelay = kRefineTaps / 2;

  /** @brief Samples of history the detector keeps. */
  static constexpr int kHistory = kRefineTaps;

  /**
   * @brief True peak of a buffer, as a linear magnitude.
   *
   * Measurement only — provided so tests can compare what a correct detector
   * sees against an independent meter, and so the limiter and its tests share
   * one definition of the quantity being constrained.
   */
  static float MeasureTruePeak(const float* audio, size_t num_samples);

  /**
   * @brief Peak of the reconstructed waveform around one sample position.
   * @param history kTapsPerPhase most recent samples, oldest first.
   */
  static float InterpolatedPeak(const float* history);

  /**
   * @brief Processing latency in samples.
   *
   * The lookahead delay: the limiter must see a peak before it arrives to
   * attenuate it in time, so output lags input by exactly this much. Declaring
   * it is what lets a host or an offline render compensate; latency that is not
   * reported cannot be compensated.
   */
  size_t GetLatencySamples() const { return lookahead_samples_ + kDetectorDelay; }

  /**
   * @brief Get current gain reduction in dB
   */
  float GetGainReduction() const { return gain_reduction_db_; }

  /**
   * @brief Check if limiter is engaged (GR > 0dB)
   */
  bool IsEngaged() const { return gain_reduction_db_ < 0.0f; }

private:
  float sample_rate_;
  float threshold_dbfs_;
  float attack_ms_;
  float release_ms_;

  size_t lookahead_samples_;
  float threshold_linear_ = 1.0f;

  // Audio delay line: detector group delay + lookahead, so the gain computed
  // for a sample is applied to that same sample.
  std::vector<float> audio_delay_;
  std::vector<float> audio_delay_r_;
  size_t audio_pos_ = 0;

  // Interpolation history, per channel.
  std::vector<float> det_history_;
  std::vector<float> det_history_r_;

  // Sliding minimum of required gain over [k, k+L].
  std::vector<float> req_gain_;
  size_t req_pos_ = 0;

  // Moving average of those minima, with a running sum.
  std::vector<float> min_gain_;
  size_t min_pos_ = 0;
  double min_sum_ = 0.0;

  float current_gain_ = 1.0f;
  float release_rise_ = 1.0f;

  // Retained for metering and for the legacy helpers below.
  float envelope_db_;
  float gain_reduction_db_;
  float attack_coef_;
  float release_coef_;

  void AllocateState();
  void ProcessInternal(float* left, float* right, size_t num_samples, bool stereo);

  float FindPeakInLookahead() const;
  float CalculateGainReduction(float peak_dbfs);
  void UpdateEnvelope(float target_db, bool is_attack);
};

}  // namespace EchoSoundLab::DSP
