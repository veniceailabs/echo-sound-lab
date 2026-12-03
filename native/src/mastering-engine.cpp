#include "echo/mastering-engine.h"

#include <limits>
#include "echo/utils/simd-math.h"
#include <algorithm>
#include <cmath>
#include <cstring>

namespace EchoSoundLab {

namespace {

/**
 * Solve the makeup gain that lands the programme on its loudness target.
 *
 * WHY A PLAIN FIXED-POINT STEP IS NOT ENOUGH
 *
 * The obvious update is `gain += (target - achieved)`, which assumes one decibel
 * of makeup buys one decibel of loudness. That holds only while the limiter is
 * idle. Once it is working — which is exactly when a loudness target is hard to
 * reach — a decibel of makeup buys markedly less, because the limiter gives most
 * of it straight back. The iteration then crawls towards the target and stops
 * short when the iteration budget runs out.
 *
 * That is not hypothetical: when TruePeakLimiter became a real true-peak limiter
 * it started removing substantially more gain, and a -14 LUFS target began
 * delivering -16.98 LUFS.
 *
 * So the slope is measured rather than assumed. After the first probe the local
 * gain-to-loudness slope is estimated from the last two points and the step is
 * divided by it — a secant iteration. The slope is clamped so a flat or noisy
 * pair cannot produce a wild step, the step itself is capped, and the best point
 * seen is kept in case the search wanders.
 *
 * @param gain_db  in/out: starting estimate, left holding the best solution
 * @param target   loudness target in LUFS
 * @param probe    returns the achieved LUFS for a candidate makeup gain
 */
template <typename Probe>
void SolveMakeupGain(float& gain_db, float target, Probe probe) {
  constexpr int MAX_ITERATIONS = 12;
  constexpr float TOLERANCE_LU = 0.1f;
  constexpr float MAX_STEP_DB = 12.0f;
  // A limiter working hard still passes some loudness through; below this the
  // slope estimate is treated as unreliable rather than divided by.
  constexpr float MIN_SLOPE = 0.05f;

  float prev_gain = 0.0f;
  float prev_achieved = 0.0f;
  bool have_prev = false;

  float best_gain = gain_db;
  float best_abs_error = std::numeric_limits<float>::max();

  for (int iter = 0; iter < MAX_ITERATIONS; ++iter) {
    const float achieved = probe(gain_db);
    if (!std::isfinite(achieved)) break;

    const float error_lu = target - achieved;
    if (std::abs(error_lu) < best_abs_error) {
      best_abs_error = std::abs(error_lu);
      best_gain = gain_db;
    }
    if (std::abs(error_lu) < TOLERANCE_LU) break;

    float step = error_lu;
    if (have_prev) {
      const float d_gain = gain_db - prev_gain;
      const float d_achieved = achieved - prev_achieved;
      if (std::abs(d_gain) > 1e-4f && d_achieved > 1e-4f) {
        const float slope = d_achieved / d_gain;
        step = error_lu / std::max(MIN_SLOPE, std::min(1.0f, slope));
      }
    }
    step = std::max(-MAX_STEP_DB, std::min(MAX_STEP_DB, step));

    prev_gain = gain_db;
    prev_achieved = achieved;
    have_prev = true;
    gain_db += step;
  }

  gain_db = best_gain;
}

}  // namespace


namespace {

// Replace any non-finite sample with silence, returning how many were found.
//
// A single NaN or Infinity reaching the chain used to contaminate the entire
// output buffer, and — because the limiter, compressor and loudness meter all
// carry state across calls — it poisoned the engine permanently: every
// subsequent block came back NaN until Reset(). One bad sample from any upstream
// source destroyed the rest of the master with no indication.
//
// Substituting silence keeps the render usable. The count is surfaced through
// GetNonFiniteInputCount() so the condition is diagnosable rather than hidden,
// on the same principle as the recorder's overrun counter: never fail silently.
size_t SanitizeNonFinite(float* buffer, size_t num_samples) {
  size_t found = 0;
  for (size_t i = 0; i < num_samples; ++i) {
    if (!std::isfinite(buffer[i])) {
      buffer[i] = 0.0f;
      ++found;
    }
  }
  return found;
}

}  // namespace

MasteringEngine::MasteringEngine(float sample_rate)
    : sample_rate_(sample_rate), target_lufs_(-14.0f) {
  // Initialize all DSP components
  eq_ = std::make_unique<DSP::ParametricEQ>(sample_rate);
  compressor_ = std::make_unique<DSP::MultibandCompressor>(sample_rate);
  saturation_ = std::make_unique<DSP::Saturation>(sample_rate);
  limiter_ = std::make_unique<DSP::TruePeakLimiter>(sample_rate);
  metering_ = std::make_unique<DSP::LUFSMeter>(sample_rate);

  // Set default compressor configuration (4-band)
  DSP::MultibandCompressor::BandDefinition band0 = {
      20.0f, {4.0f, -24.0f, 20.0f, 300.0f, 0.0f}};
  DSP::MultibandCompressor::BandDefinition band1 = {
      250.0f, {3.0f, -18.0f, 15.0f, 200.0f, 0.0f}};
  DSP::MultibandCompressor::BandDefinition band2 = {
      2000.0f, {2.5f, -16.0f, 10.0f, 150.0f, 0.0f}};
  DSP::MultibandCompressor::BandDefinition band3 = {
      8000.0f, {2.0f, -14.0f, 8.0f, 100.0f, 0.0f}};

  compressor_->SetBand(0, band0);
  compressor_->SetBand(1, band1);
  compressor_->SetBand(2, band2);
  compressor_->SetBand(3, band3);
}

MasteringEngine::~MasteringEngine() = default;

void MasteringEngine::EnsureStereoProcessors() {
  if (!eq_r_) {
    eq_r_ = std::make_unique<DSP::ParametricEQ>(sample_rate_);
    compressor_r_ = std::make_unique<DSP::MultibandCompressor>(sample_rate_);
    saturation_r_ = std::make_unique<DSP::Saturation>(sample_rate_);
    for (int i = 0; i < DSP::ParametricEQ::NUM_BANDS; ++i) {
      eq_r_->SetBand(i, eq_->GetBand(i));
    }
  }
  if (!limiter_r_) {
    limiter_r_ = std::make_unique<DSP::TruePeakLimiter>(sample_rate_);
    limiter_r_->SetParameters(limiter_threshold_dbfs_, 0.5f, 100.0f);
  }
}

void MasteringEngine::PrepareForRealtime() {
  // Everything the real-time path can touch, allocated up front so no callback
  // ever has to.
  EnsureStereoProcessors();
}

std::pair<std::vector<float>, std::vector<float>> MasteringEngine::ProcessStereoBlock(
    const float* left, const float* right, size_t num_samples) {
  EnsureStereoProcessors();

  std::vector<float> buf_l(left, left + num_samples);
  std::vector<float> buf_r(right, right + num_samples);

  non_finite_input_count_ += SanitizeNonFinite(buf_l.data(), num_samples);
  non_finite_input_count_ += SanitizeNonFinite(buf_r.data(), num_samples);

  if (num_samples > 0 && num_samples < MinReliableBlockSamples()) {
    ++short_block_call_count_;
  }

  // 1-3. Tone and dynamics, per channel with independent state.
  eq_->ProcessBlock(buf_l.data(), num_samples);
  eq_r_->ProcessBlock(buf_r.data(), num_samples);
  // Stereo-linked so the louder channel can't duck further than the quieter
  // one and drag the image with it.
  compressor_->ProcessStereo(buf_l.data(), buf_r.data(), num_samples);
  saturation_->ProcessBlock(buf_l.data(), num_samples);
  saturation_r_->ProcessBlock(buf_r.data(), num_samples);

  // 4. Solve for one shared makeup gain against the stereo-summed loudness.
  const float pre_limit_lufs =
      DSP::LUFSMeter::CalculateLUFSStereo(buf_l.data(), buf_r.data(), num_samples, sample_rate_);
  float makeup_gain_db = CalculateMakeupGain(pre_limit_lufs, target_lufs_);

  if (pre_limit_lufs > -100.0f) {
    std::vector<float> scratch_l(num_samples), scratch_r(num_samples);
    SolveMakeupGain(makeup_gain_db, target_lufs_, [&](float gain_db) {
      std::copy(buf_l.begin(), buf_l.end(), scratch_l.begin());
      std::copy(buf_r.begin(), buf_r.end(), scratch_r.begin());
      ApplyGainToBuffer(scratch_l.data(), num_samples, gain_db);
      ApplyGainToBuffer(scratch_r.data(), num_samples, gain_db);

      DSP::TruePeakLimiter trial(sample_rate_);
      trial.SetParameters(limiter_threshold_dbfs_, 0.5f, 100.0f);
      trial.ProcessStereo(scratch_l.data(), scratch_r.data(), num_samples);

      return DSP::LUFSMeter::CalculateLUFSStereo(
          scratch_l.data(), scratch_r.data(), num_samples, sample_rate_);
    });
  }

  ApplyGainToBuffer(buf_l.data(), num_samples, makeup_gain_db);
  ApplyGainToBuffer(buf_r.data(), num_samples, makeup_gain_db);

  // 5. Stereo-linked limiting.
  limiter_->ProcessStereo(buf_l.data(), buf_r.data(), num_samples);

  // 6. Meter the finished programme (interleave for BS.1770 channel summing).
  metering_->Reset();
  std::vector<float> interleaved(num_samples * 2);
  for (size_t i = 0; i < num_samples; ++i) {
    interleaved[i * 2] = buf_l[i];
    interleaved[i * 2 + 1] = buf_r[i];
  }
  metering_->ProcessBlock(interleaved.data(), interleaved.size(), 2);

  // Report the BS.1770 channel-summed loudness rather than the meter's
  // interleaved average, which reads ~3 LU low for stereo.
  stereo_integrated_lufs_ =
      DSP::LUFSMeter::CalculateLUFSStereo(buf_l.data(), buf_r.data(), num_samples, sample_rate_);
  has_stereo_lufs_ = true;

  return {std::move(buf_l), std::move(buf_r)};
}

std::vector<float> MasteringEngine::ProcessBlock(const float* input_audio,
                                                  size_t num_samples,
                                                  int num_channels) {
  // Create working buffer
  std::vector<float> working_buffer(input_audio, input_audio + num_samples);

  // Guard the chain against non-finite input before any stateful stage sees it.
  non_finite_input_count_ += SanitizeNonFinite(working_buffer.data(), num_samples);

  // A buffer shorter than the BS.1770 measurement window cannot yield a
  // meaningful loudness figure, so the gain solved from it is wrong. Count it so
  // the caller can tell the render was produced under invalid conditions rather
  // than discovering it by ear.
  if (num_samples > 0 && num_samples < MinReliableBlockSamples()) {
    ++short_block_call_count_;
  }

  // Processing chain:
  // 1. EQ
  eq_->ProcessBlock(working_buffer.data(), num_samples);

  // 2. Multiband Compression
  compressor_->ProcessBlock(working_buffer.data(), num_samples);

  // 3. Saturation
  saturation_->ProcessBlock(working_buffer.data(), num_samples);

  // 4. Loudness normalisation. This has to happen *before* the limiter --
  // applying makeup gain after it would push peaks straight back through the
  // ceiling with nothing left to catch them.
  //
  // Limiting itself removes loudness, so a single open-loop gain calculation
  // undershoots the target on dense material. We solve for the pre-limiter
  // gain on scratch copies, then commit exactly one real limiter pass. Doing
  // it this way (rather than re-limiting in place) keeps the total latency at
  // a single lookahead delay instead of accumulating one per iteration.
  const float pre_limit_lufs =
      DSP::LUFSMeter::CalculateLUFS(working_buffer.data(), num_samples, num_channels);
  float makeup_gain_db = CalculateMakeupGain(pre_limit_lufs, target_lufs_);

  if (pre_limit_lufs > -100.0f) {
    std::vector<float> scratch(num_samples);
    SolveMakeupGain(makeup_gain_db, target_lufs_, [&](float gain_db) {
      std::copy(working_buffer.begin(), working_buffer.end(), scratch.begin());
      ApplyGainToBuffer(scratch.data(), num_samples, gain_db);

      // Trial limit with a throwaway limiter so the real one keeps clean state.
      DSP::TruePeakLimiter trial(sample_rate_);
      trial.SetParameters(limiter_threshold_dbfs_, 0.5f, 100.0f);
      trial.ProcessBlock(scratch.data(), num_samples);

      return DSP::LUFSMeter::CalculateLUFS(scratch.data(), num_samples, num_channels);
    });
  }

  ApplyGainToBuffer(working_buffer.data(), num_samples, makeup_gain_db);

  // 5. True Peak Limiter -- final stage, guarantees the ceiling.
  limiter_->ProcessBlock(working_buffer.data(), num_samples);

  // 6. Final metering
  metering_->ProcessBlock(working_buffer.data(), num_samples, num_channels);

  return working_buffer;
}


// ── Real-time master bus ────────────────────────────────────────────────────
//
// Shares the offline path's processors. The only thing it leaves out is the
// loudness solver, because integrated loudness is a whole-programme quantity
// and cannot be inferred from one callback.


// ── Parameter automation ────────────────────────────────────────────────────
//
// The scheduler in automation.h is parameter-agnostic. What differs per
// parameter is only where the value is applied in the chain, and how finely.

float MasteringEngine::GainDbAtSample(uint64_t sample_position) {
  return Automation(AutomatableParam::MasterGainDb).ValueAt(sample_position);
}

void MasteringEngine::ApplyAutomatedGain(float* buffer, size_t num_samples,
                                         uint64_t block_start) {
  auto& gain = Automation(AutomatableParam::MasterGainDb);

  if (!gain.HasScheduledEvents()) {
    // Fast path: constant gain, one multiply per sample and no transcendentals.
    const float db = gain.CurrentValue();
    if (db != 0.0f) {
      ApplyGainToBuffer(buffer, num_samples, db);
    }
    return;
  }

  // Sample-accurate application: the gain multiplier is recomputed per sample,
  // so a move lands on the sample it was scheduled for regardless of where the
  // callback boundary falls.
  for (size_t i = 0; i < num_samples; ++i) {
    const float db = gain.ValueAt(block_start + i);
    // Same dB->linear as the static path (SIMDMath::DbToLinear). Using a
    // different formula here made the two paths disagree by ~1e-7, which made
    // the moment the engine switched between them audible to a bit-exact
    // comparison.
    buffer[i] *= Utils::SIMDMath::DbToLinear(db);
  }
}

bool MasteringEngine::ScheduleParameterRamp(AutomatableParam param, float target,
                                            uint64_t start_sample,
                                            uint64_t duration_samples) {
  // Clamp to each parameter's legal range at schedule time, so an out-of-range
  // automation lane cannot drive the engine somewhere it cannot go.
  float clamped = target;
  switch (param) {
    case AutomatableParam::MasterGainDb:
      clamped = std::clamp(target, -60.0f, 24.0f);
      break;
    case AutomatableParam::LimiterThresholdDb:
      clamped = std::clamp(target, -24.0f, 0.0f);
      break;
    default:
      break;
  }
  return Automation(param).ScheduleRamp(clamped, start_sample, duration_samples,
                                        sample_clock_);
}

bool MasteringEngine::ScheduleParameterStep(AutomatableParam param, float target,
                                            uint64_t at_sample) {
  return ScheduleParameterRamp(param, target, at_sample, 0);
}

float MasteringEngine::GetParameterValue(AutomatableParam param) const {
  return Automation(param).CurrentValue();
}

bool MasteringEngine::IsParameterAutomated(AutomatableParam param) const {
  return Automation(param).HasScheduledEvents();
}

size_t MasteringEngine::GetDroppedAutomationEventCount() const {
  size_t total = 0;
  for (const auto& a : automation_) total += a.DroppedEventCount();
  return total;
}

void MasteringEngine::ScheduleMasterGainRamp(float target_db, uint64_t start_sample,
                                             uint64_t duration_samples) {
  ScheduleParameterRamp(AutomatableParam::MasterGainDb, target_db, start_sample,
                        duration_samples);
}

void MasteringEngine::RampMasterGainDb(float target_db, float duration_ms) {
  const double samples = (duration_ms <= 0.0f)
                             ? 0.0
                             : (static_cast<double>(duration_ms) / 1000.0) * sample_rate_;
  ScheduleMasterGainRamp(target_db, sample_clock_,
                         static_cast<uint64_t>(samples < 0.0 ? 0.0 : samples));
}

/**
 * Apply any automated limiter threshold for this block.
 *
 * BLOCK-ACCURATE, NOT SAMPLE-ACCURATE, and deliberately so: TruePeakLimiter
 * takes its threshold through SetParameters, not per sample. The scheduler
 * resolves the value at the block's first sample and the stage holds it for the
 * callback. With a 64-sample callback that is 1.3 ms of granularity.
 *
 * This is the honest boundary of the current design: the scheduler is
 * sample-accurate everywhere, but a stage can only be as fine as its own
 * interface allows.
 */
void MasteringEngine::ApplyAutomatedLimiterThreshold(uint64_t block_start) {
  auto& threshold = Automation(AutomatableParam::LimiterThresholdDb);
  if (!threshold.HasScheduledEvents()) return;

  const float db = threshold.ValueAt(block_start);
  limiter_threshold_dbfs_ = db;
  limiter_->SetParameters(db, 0.5f, 100.0f);
  if (limiter_r_) limiter_r_->SetParameters(db, 0.5f, 100.0f);
}

size_t MasteringEngine::GetLatencySamples() const {
  // Summed from the active stages, not asserted as a constant. Every stage
  // implements GetLatencySamples(); adding a latency-producing stage to the
  // chain without adding it here would silently break compensation, so the
  // sum is written to mirror the processing order exactly.
  //
  // Only the limiter delays the signal today. EQ, the multiband crossover tree
  // and saturation are minimum-phase or memoryless: they have group delay and
  // ringing but no bulk delay. Verified by impulse — with the limiter open the
  // chain's first non-zero output lands on the limiter's lookahead exactly,
  // with nothing added by the stages before it.
  size_t total = 0;
  if (eq_) total += eq_->GetLatencySamples();
  if (compressor_) total += DSP::MultibandCompressor::GetLatencySamples();
  if (saturation_) total += saturation_->GetLatencySamples();
  if (limiter_) total += limiter_->GetLatencySamples();
  return total;
}

void MasteringEngine::SetMasterGainDb(float gain_db) {
  // An explicit set overrides automation entirely, discarding anything queued.
  // Use RampMasterGainDb for a move that should glide.
  const float clamped = std::clamp(gain_db, -60.0f, 24.0f);
  Automation(AutomatableParam::MasterGainDb).ResetTo(clamped);
}

std::vector<float> MasteringEngine::ProcessRealtimeBlock(const float* input_audio,
                                                         size_t num_samples,
                                                         int num_channels) {
  std::vector<float> buffer(input_audio, input_audio + num_samples);
  non_finite_input_count_ += SanitizeNonFinite(buffer.data(), num_samples);

  // Deliberately no short-block accounting here: short blocks are the normal,
  // correct case for a real-time callback.

  eq_->ProcessBlock(buffer.data(), num_samples);
  compressor_->ProcessBlock(buffer.data(), num_samples);
  saturation_->ProcessBlock(buffer.data(), num_samples);

  // Master gain, honouring any scheduled automation. Not solved, not derived
  // from this buffer.
  ApplyAutomatedGain(buffer.data(), num_samples, sample_clock_);

  ApplyAutomatedLimiterThreshold(sample_clock_);
  limiter_->ProcessBlock(buffer.data(), num_samples);

  // Continuous measurement: the meter accumulates across callbacks, so
  // momentary, short-term and integrated readings stay live and correct.
  metering_->ProcessBlock(buffer.data(), num_samples, num_channels);

  sample_clock_ += num_samples;
  return buffer;
}

std::pair<std::vector<float>, std::vector<float>>
MasteringEngine::ProcessRealtimeStereoBlock(const float* left,
                                            const float* right,
                                            size_t num_samples) {
  EnsureStereoProcessors();

  std::vector<float> buf_l(left, left + num_samples);
  std::vector<float> buf_r(right, right + num_samples);

  non_finite_input_count_ += SanitizeNonFinite(buf_l.data(), num_samples);
  non_finite_input_count_ += SanitizeNonFinite(buf_r.data(), num_samples);

  eq_->ProcessBlock(buf_l.data(), num_samples);
  eq_r_->ProcessBlock(buf_r.data(), num_samples);
  compressor_->ProcessBlock(buf_l.data(), num_samples);
  compressor_r_->ProcessBlock(buf_r.data(), num_samples);
  saturation_->ProcessBlock(buf_l.data(), num_samples);
  saturation_r_->ProcessBlock(buf_r.data(), num_samples);

  // Both channels take the identical gain curve from one clock position, so a
  // fader move cannot skew the stereo image. The curve is evaluated once per
  // sample and shared, and the ramp is retired once rather than per channel.
  const uint64_t block_start = sample_clock_;
  auto& gain_automation = Automation(AutomatableParam::MasterGainDb);
  if (gain_automation.HasScheduledEvents()) {
    for (size_t i = 0; i < num_samples; ++i) {
      // One evaluation per sample, shared by both channels: evaluating the
      // scheduler twice would advance its cursor twice and desynchronise them.
      const float gain = Utils::SIMDMath::DbToLinear(gain_automation.ValueAt(block_start + i));
      buf_l[i] *= gain;
      buf_r[i] *= gain;
    }
  } else {
    const float db = gain_automation.CurrentValue();
    if (db != 0.0f) {
      ApplyGainToBuffer(buf_l.data(), num_samples, db);
      ApplyGainToBuffer(buf_r.data(), num_samples, db);
    }
  }

  // One limiter across the pair would be correct stereo-linked behaviour; the
  // offline path already links them. Until the linked real-time limiter lands,
  // process each side with its own limiter state, which is what the existing
  // stereo offline path does for its trial passes.
  ApplyAutomatedLimiterThreshold(block_start);
  limiter_->ProcessBlock(buf_l.data(), num_samples);
  limiter_r_->ProcessBlock(buf_r.data(), num_samples);

  sample_clock_ += num_samples;
  return {buf_l, buf_r};
}

float MasteringEngine::SolveProgrammeGainDb(const float* audio,
                                            size_t num_samples,
                                            int num_channels) {
  if (num_samples == 0) return 0.0f;

  // Pass one of the two-pass delivery path.
  //
  // The gain must be solved from the programme as the chain will present it to
  // the limiter, not from the raw input: EQ, compression and saturation all
  // change level. Measuring the raw programme instead left a 3.5 LU error.
  //
  // These are the same processor instances the render will use, so the analysis
  // sees exactly the chain the master goes through. Their state is reset
  // afterwards so pass two starts clean.
  std::vector<float> scratch_source(audio, audio + num_samples);
  SanitizeNonFinite(scratch_source.data(), num_samples);

  eq_->ProcessBlock(scratch_source.data(), num_samples);
  compressor_->ProcessBlock(scratch_source.data(), num_samples);
  saturation_->ProcessBlock(scratch_source.data(), num_samples);

  const float programme_lufs =
      DSP::LUFSMeter::CalculateLUFS(scratch_source.data(), num_samples, num_channels);
  if (programme_lufs <= -100.0f) return 0.0f;

  float gain_db = CalculateMakeupGain(programme_lufs, target_lufs_);

  constexpr int MAX_ITERATIONS = 4;
  constexpr float TOLERANCE_LU = 0.1f;
  std::vector<float> scratch(num_samples);

  for (int iter = 0; iter < MAX_ITERATIONS; ++iter) {
    std::copy(scratch_source.begin(), scratch_source.end(), scratch.begin());
    ApplyGainToBuffer(scratch.data(), num_samples, gain_db);

    DSP::TruePeakLimiter trial(sample_rate_);
    trial.SetParameters(limiter_threshold_dbfs_, 0.5f, 100.0f);
    trial.ProcessBlock(scratch.data(), num_samples);

    const float achieved =
        DSP::LUFSMeter::CalculateLUFS(scratch.data(), num_samples, num_channels);
    const float error_lu = target_lufs_ - achieved;
    if (std::abs(error_lu) < TOLERANCE_LU) break;
    gain_db += error_lu;
  }

  // Analysis consumed the pre-gain stages' state; hand pass two a clean chain.
  eq_->Reset();
  compressor_->Reset();
  saturation_->Reset();
  limiter_->Reset();
  metering_->Reset();

  return gain_db;
}

void MasteringEngine::SetLUFSTarget(float lufs) {
  target_lufs_ = std::clamp(lufs, -23.0f, -7.0f);
}

void MasteringEngine::SetEQBand(int band,
                                 const DSP::ParametricEQ::BandParameters& params) {
  if (band >= 0 && band < DSP::ParametricEQ::NUM_BANDS) {
    eq_->SetBand(band, params);
  }
}

void MasteringEngine::SetCompressorBand(
    int band, const DSP::MultibandCompressor::BandDefinition& band_def) {
  if (band >= 0 && band < DSP::MultibandCompressor::NUM_BANDS) {
    compressor_->SetBand(band, band_def);
  }
}

void MasteringEngine::SetSaturation(float amount, float drive) {
  saturation_->SetParameters(std::clamp(amount, 0.0f, 1.0f),
                            std::clamp(drive, 0.0f, 2.0f),
                            DSP::Saturation::SaturationCurve::TANH);
}

void MasteringEngine::SetLimiterThreshold(float threshold_dbfs) {
  // Seed the scheduler too, so the parameter reports its real value and any
  // later ramp starts from where the limiter actually is.
  Automation(AutomatableParam::LimiterThresholdDb).ResetTo(threshold_dbfs);
  limiter_threshold_dbfs_ = threshold_dbfs;
  limiter_->SetParameters(threshold_dbfs, 0.5f, 100.0f);
}

DSP::LUFSMeter::LoudnessMetrics MasteringEngine::GetMetrics() const {
  DSP::LUFSMeter::LoudnessMetrics metrics = metering_->GetMetrics();
  if (has_stereo_lufs_) {
    metrics.integrated_lufs = stereo_integrated_lufs_;
  }
  return metrics;
}

float MasteringEngine::GetCompressorGainReduction(int band) const {
  return compressor_->GetGainReduction(band);
}

float MasteringEngine::GetLimiterGainReduction() const {
  return limiter_->GetGainReduction();
}

void MasteringEngine::SeekTo(uint64_t position) {
  sample_clock_ = position;
  // Re-seat every timeline. Without this the scheduler's cursor would still be
  // where playback left it, and the first block after a seek would replay or
  // skip whatever moves lie between the two positions.
  for (auto& a : automation_) a.SeekTo(position);
}

void MasteringEngine::Reset() {
  non_finite_input_count_ = 0;
  short_block_call_count_ = 0;
  for (auto& a : automation_) a.ResetTo(0.0f);
  Automation(AutomatableParam::LimiterThresholdDb).ResetTo(limiter_threshold_dbfs_);
  sample_clock_ = 0;
  if (limiter_r_) limiter_r_->Reset();
  has_stereo_lufs_ = false;
  stereo_integrated_lufs_ = -100.0f;
  if (eq_r_) {
    eq_r_->Reset();
    compressor_r_->Reset();
    saturation_r_->Reset();
  }
  eq_->Reset();
  compressor_->Reset();
  saturation_->Reset();
  limiter_->Reset();
  metering_->Reset();
}

float MasteringEngine::CalculateMakeupGain(float input_lufs, float target_lufs) {
  if (input_lufs < -100.0f) return 0.0f;  // Silent input
  return target_lufs - input_lufs;
}

void MasteringEngine::ApplyGainToBuffer(float* audio, size_t num_samples,
                                        float gain_db) {
  if (gain_db == 0.0f) return;
  Utils::SIMDMath::MultiplyByGain(audio, num_samples, gain_db);
}

}  // namespace EchoSoundLab
