#pragma once

#include <cstddef>
#include <array>
#include "echo/automation.h"

#include "dsp/metering.h"
#include "dsp/eq.h"
#include "dsp/compressor.h"
#include "dsp/limiter.h"
#include "dsp/saturation.h"
#include <memory>
#include <utility>
#include <vector>

namespace EchoSoundLab {

/**
 * @brief Main Mastering Engine
 * Orchestrates the complete mastering chain: EQ → Compression → Saturation → Limiting → Metering
 */
class MasteringEngine {
public:
  /**
   * @param sample_rate Sample rate in Hz (typically 48000)
   */
  explicit MasteringEngine(float sample_rate = 48000.0f);

  ~MasteringEngine();

  /**
   * @brief Process audio through the mastering chain.
   *
   * WHOLE-PROGRAMME PROCESSOR — NOT A STREAMING PROCESSOR.
   *
   * The loudness stage solves for a single gain from the loudness it measures in
   * the buffer it is given. BS.1770 needs 400 ms blocks to produce a meaningful
   * figure, so calling this with short buffers measures noise and applies the
   * wrong gain to each one. The result is not merely less accurate, it is a
   * different render:
   *
   *   1 s of 440 Hz at -14 LUFS target, measured
   *     one 48000-sample call : output RMS 0.2358
   *     750 x 64-sample calls : output RMS 0.5600   (~ +8 dB)
   *
   * Pass the whole programme in one call, as `masterFile` does. The name
   * "ProcessBlock" is historical; it does not mean this is safe to drive from an
   * audio callback. `MIN_RELIABLE_BLOCK_SAMPLES` is the threshold below which a
   * warning is emitted, and `GetShortBlockCallCount()` reports how often it was
   * crossed.
   *
   * Making this genuinely block-size independent requires a two-pass or
   * look-ahead loudness architecture and is a deliberate design change, not a
   * bug fix.
   *
   * @param input_audio Input samples
   * @param num_samples Number of samples
   * @param num_channels Number of audio channels
   * @return Processed audio (same length)
   */
  std::vector<float> ProcessBlock(const float* input_audio, size_t num_samples, int num_channels);

  /**
   * @brief Real-time master bus processing. Block-size independent.
   *
   * This is the live path: the same EQ, multiband compression, saturation and
   * true-peak limiting the offline path uses, driven from an audio callback.
   *
   * It differs from ProcessBlock in exactly one respect, and that difference is
   * the whole point: it does NOT solve for a loudness target. Integrated
   * loudness is a whole-programme quantity, so recomputing master gain from a
   * 64-sample fragment as though the fragment were the programme produced an
   * 8.5 dB error. Instead this applies a static master gain the caller sets
   * (from automation, or from an offline analysis pass), and every stage carries
   * its state across callbacks so the result does not depend on how the audio
   * was chopped up.
   *
   * The loudness meter still accumulates continuously, so momentary, short-term
   * and integrated readings remain available live through GetMetrics() — the
   * engine measures loudness in real time, it just does not chase it.
   *
   * Real-time safety: no allocation beyond the returned buffer, no locking, no
   * I/O, no whole-programme analysis.
   *
   * @param input_audio Input samples
   * @param num_samples Number of samples in this callback
   * @param num_channels Channel count for metering
   * @return Processed audio (same length)
   */
  std::vector<float> ProcessRealtimeBlock(const float* input_audio,
                                          size_t num_samples,
                                          int num_channels);

  /**
   * @brief Real-time stereo master bus processing. Block-size independent.
   * @return {processed_left, processed_right}
   */
  std::pair<std::vector<float>, std::vector<float>> ProcessRealtimeStereoBlock(
      const float* left, const float* right, size_t num_samples);

  /**
   * @brief Pre-allocate every lazily-created processor and buffer.
   *
   * Must be called before driving ProcessRealtime*Block from an audio callback.
   * The stereo processors and the right-channel limiter are otherwise created on
   * first use, and allocating inside a real-time callback is exactly the kind of
   * unbounded work that causes dropouts. This is the prepare-to-play step.
   */
  void PrepareForRealtime();

  /**
   * @brief Ramp the master gain to a target over a duration, starting now.
   *
   * Sample-accurate and block-size independent: the ramp is positioned on the
   * engine's absolute sample clock, so the gain at any given sample is the same
   * value no matter where callback boundaries happen to fall. A ramp spanning
   * three 64-sample callbacks produces exactly the audio one 192-sample callback
   * would.
   *
   * Ramping rather than jumping is what keeps a fader move from clicking: an
   * instantaneous gain change is a step discontinuity in the waveform.
   *
   * @param target_db Destination gain
   * @param duration_ms Ramp length. Zero or negative jumps immediately.
   */
  void RampMasterGainDb(float target_db, float duration_ms);

  /**
   * @brief Schedule a master gain ramp at an absolute sample position.
   *
   * The form automation playback uses: an automation lane knows the sample at
   * which a move begins, not "now". Scheduling in the past is clamped to the
   * current position rather than silently dropped.
   */
  void ScheduleMasterGainRamp(float target_db, uint64_t start_sample, uint64_t duration_samples);

  /**
   * @brief Schedule a linear move on any automatable parameter.
   *
   * The generic entry point. `RampMasterGainDb` and friends are thin wrappers
   * over this; nothing about the scheduler is specific to the master fader.
   *
   * @return false if that parameter's event queue is full (the event is dropped
   *         and counted by GetDroppedAutomationEventCount).
   */
  bool ScheduleParameterRamp(AutomatableParam param, float target,
                             uint64_t start_sample, uint64_t duration_samples);

  /** @brief Schedule an instantaneous change at a sample position. */
  bool ScheduleParameterStep(AutomatableParam param, float target, uint64_t at_sample);

  /** @brief Settled value of a parameter (no in-flight motion applied). */
  float GetParameterValue(AutomatableParam param) const;

  /** @brief Whether a parameter has motion scheduled or in flight. */
  bool IsParameterAutomated(AutomatableParam param) const;

  /**
   * @brief Automation events refused because a queue was full.
   *
   * Non-zero means automation was lost. Surfaced rather than swallowed.
   */
  size_t GetDroppedAutomationEventCount() const;

  /**
   * @brief Total processing latency of the chain, in samples.
   *
   * The sum of every stage that delays the signal. Today only the true-peak
   * limiter does, through its lookahead; EQ, compression and saturation are
   * zero-latency. A stage added later must be added here or compensation will
   * be wrong.
   *
   * THE PDC CONTRACT. Output lags input by this much. A real-time host uses it
   * to align this path against others; an offline render uses it to deliver a
   * file time-aligned with its source. Latency that is not declared cannot be
   * compensated, and before this existed every master ESL produced was 241
   * samples (5.02 ms) late against its source, with 5 ms truncated off the end.
   */
  size_t GetLatencySamples() const;

  /** @brief Samples processed by the real-time path since construction or Reset. */
  uint64_t GetSampleClock() const { return sample_clock_; }

  /**
   * @brief Move the real-time path's clock without processing audio.
   *
   * The counterpart of the graph's SetSampleClock, and it exists for the same
   * reason: so a transport can seek, loop, or start an offline render part-way
   * in and have this path agree about where "here" is. Every automation
   * timeline is re-seated from the new position, so the gain at a given sample
   * is the same value whether playback reached it or jumped to it.
   *
   * Not a Reset. Filter and limiter state are deliberately left alone -- this
   * moves the play head, it does not rebuild the chain.
   */
  void SeekTo(uint64_t position);

  /** @brief Whether a master gain ramp is currently scheduled or in progress. */
  bool IsGainRampActive() const {
    return Automation(AutomatableParam::MasterGainDb).HasScheduledEvents();
  }

  /**
   * @brief Static master gain in dB applied by the real-time path.
   *
   * Set from automation, or from the gain an offline analysis pass solved for.
   * Never recomputed per callback.
   */
  void SetMasterGainDb(float gain_db);
  float GetMasterGainDb() const {
    // The scheduler owns the value. Keeping a second copy here meant a ramp
    // could settle without this reflecting it.
    return Automation(AutomatableParam::MasterGainDb).CurrentValue();
  }

  /**
   * @brief Solve the master gain that would hit a loudness target for a whole
   *        programme, without rendering it.
   *
   * The first pass of the two-pass delivery workflow: analyse the complete
   * programme, derive the gain, then hand it to SetMasterGainDb so the shared
   * chain renders the final master deterministically. This is where exact LUFS
   * targeting legitimately belongs.
   *
   * @param audio Complete programme
   * @param num_samples Length of the complete programme
   * @param num_channels Channel count
   * @return Gain in dB to reach the configured target
   */
  float SolveProgrammeGainDb(const float* audio, size_t num_samples, int num_channels);

  /**
   * @brief Shortest buffer for which the loudness target is meaningful.
   *
   * 400 ms — the BS.1770 measurement block — at the engine's sample rate.
   */
  size_t MinReliableBlockSamples() const {
    return static_cast<size_t>(sample_rate_ * 0.4f);
  }

  /**
   * @brief How many times Process*Block was called with too short a buffer.
   *
   * Non-zero means the loudness target was computed from a buffer too short to
   * measure, and the render is not the one a whole-programme call would produce.
   */
  size_t GetShortBlockCallCount() const { return short_block_call_count_; }

  /**
   * @brief Process a planar stereo pair as a single programme.
   *
   * Differs from calling ProcessBlock twice in three ways that matter:
   *  - loudness is measured with BS.1770 channel summing, not per-channel;
   *  - one common makeup gain is applied to both channels;
   *  - the limiter is stereo-linked.
   * Processing channels independently would mis-report loudness by ~3 LU and
   * let gain differences smear the stereo image.
   *
   * @param left Left channel samples
   * @param right Right channel samples
   * @param num_samples Samples per channel
   * @return {processed_left, processed_right}
   */
  std::pair<std::vector<float>, std::vector<float>> ProcessStereoBlock(
      const float* left, const float* right, size_t num_samples);

  /**
   * @brief Set target LUFS for output
   * @param lufs Target loudness (-23 to -14, -13 for radio, -7 for dynamic)
   */
  void SetLUFSTarget(float lufs);

  /**
   * @brief Set EQ band parameters
   */
  void SetEQBand(int band, const DSP::ParametricEQ::BandParameters& params);

  /**
   * @brief Set compression for a frequency band
   */
  void SetCompressorBand(int band_index, const DSP::MultibandCompressor::BandDefinition& definition);

  /**
   * @brief Set saturation parameters
   */
  void SetSaturation(float amount, float drive);

  /**
   * @brief Set limiter parameters
   */
  void SetLimiterThreshold(float threshold_dbfs);

  /**
   * @brief Get loudness metrics from last processed block
   */
  DSP::LUFSMeter::LoudnessMetrics GetMetrics() const;

  /**
   * @brief Get current gain reduction on compressor (for visualization)
   */
  float GetCompressorGainReduction(int band) const;

  /**
   * @brief Get current limiter gain reduction
   */
  float GetLimiterGainReduction() const;

  /**
   * @brief Reset all processing state
   */
  void Reset();

  /**
   * @brief How many non-finite input samples have been replaced with silence.
   *
   * A NaN or Infinity reaching the chain used to contaminate the whole output
   * buffer and, because the stages are stateful, poison the engine until
   * Reset(). Such samples are now substituted so the render stays usable; this
   * counter is how that substitution is surfaced. A non-zero value means the
   * signal reaching the engine was already corrupt — investigate upstream.
   */
  size_t GetNonFiniteInputCount() const { return non_finite_input_count_; }

  /**
   * @brief Get sample rate
   */
  float GetSampleRate() const { return sample_rate_; }

private:
  float sample_rate_;
  float target_lufs_;
  float limiter_threshold_dbfs_ = -0.3f;
  size_t non_finite_input_count_ = 0;
  size_t short_block_call_count_ = 0;

  /**
   * One scheduler per automatable parameter.
   *
   * Master gain interpolates linear-in-dB, which matches how a fader is
   * calibrated, so a "-6 dB over one second" move is perceptually even.
   */
  std::array<ParameterAutomation, static_cast<size_t>(AutomatableParam::Count)> automation_;

  ParameterAutomation& Automation(AutomatableParam p) {
    return automation_[static_cast<size_t>(p)];
  }
  const ParameterAutomation& Automation(AutomatableParam p) const {
    return automation_[static_cast<size_t>(p)];
  }

  /** Absolute position of the real-time path, in samples. */
  uint64_t sample_clock_ = 0;

  /** Resolve and apply any automated limiter threshold for this block. */
  void ApplyAutomatedLimiterThreshold(uint64_t block_start);

  /** Apply master gain across a block, honouring any scheduled ramp. */
  void ApplyAutomatedGain(float* buffer, size_t num_samples, uint64_t block_start);

  /** Master gain in dB at an absolute sample position. */
  float GainDbAtSample(uint64_t sample_position);
  std::unique_ptr<DSP::TruePeakLimiter> limiter_r_;

  /** Create the right-channel processors if they do not exist yet. */
  void EnsureStereoProcessors();

  // The shared meter averages interleaved channel power, which is not the
  // BS.1770 stereo figure. ProcessStereoBlock computes the correct summed
  // value and caches it here for GetMetrics to report.
  bool has_stereo_lufs_ = false;
  float stereo_integrated_lufs_ = -100.0f;

  // Processing chain components
  std::unique_ptr<DSP::ParametricEQ> eq_;
  std::unique_ptr<DSP::MultibandCompressor> compressor_;
  std::unique_ptr<DSP::Saturation> saturation_;
  std::unique_ptr<DSP::TruePeakLimiter> limiter_;
  std::unique_ptr<DSP::LUFSMeter> metering_;

  // Right-channel tone/dynamics processors. Filter and envelope state must be
  // per-channel; the limiter and meter are shared because they operate on the
  // linked stereo programme.
  std::unique_ptr<DSP::ParametricEQ> eq_r_;
  std::unique_ptr<DSP::MultibandCompressor> compressor_r_;
  std::unique_ptr<DSP::Saturation> saturation_r_;

  // Utility methods
  float CalculateMakeupGain(float input_lufs, float target_lufs);
  void ApplyGainToBuffer(float* audio, size_t num_samples, float gain_db);
};

}  // namespace EchoSoundLab
