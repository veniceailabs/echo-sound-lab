#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

namespace EchoSoundLab {

/**
 * Sample-accurate automation for a single scalar parameter.
 *
 * This is scheduling infrastructure, not fader logic. It knows nothing about
 * what the value means — gain, a threshold, a cutoff — only that a value moves
 * to a target over a span of samples. The engine instantiates one per
 * automatable parameter.
 *
 * DESIGN CONSTRAINTS (real-time path)
 *
 *  - Fixed capacity, declared at compile time. No allocation, ever.
 *  - No locks, no I/O, no unbounded loops. Activating events is amortised O(1)
 *    per sample: the cursor only moves forward.
 *  - The value at a sample position is determined by that absolute position, not
 *    by how the audio was divided into callbacks.
 *
 * ORDERING CONTRACT
 *
 * `ValueAt` must be called with non-decreasing sample positions, which is what
 * the audio path does. It is a cursor over a timeline, not a random-access
 * query, so that per-sample evaluation stays O(1) rather than searching the
 * queue for every sample.
 *
 * REPLACEMENT SEMANTICS
 *
 * Scheduling an event at sample S discards any queued event starting at or
 * after S. A newer command supersedes anything it overlaps, which is what a
 * write-mode automation pass expects. If a ramp is in flight when the new event
 * begins, the new ramp starts from the value that ramp had reached at S, so
 * moves chain continuously instead of snapping.
 */
class ParameterAutomation {
public:
  /**
   * Queue depth. 64 pending moves per parameter is far more than a callback can
   * consume, and bounding it is what keeps the structure allocation-free.
   * Overflow is counted and reported rather than silently dropped.
   */
  static constexpr size_t kMaxEvents = 64;

  /** Set the value with no scheduled motion, discarding the queue. */
  void ResetTo(float value) {
    // The baseline is the value in force before any scheduled event. Seeking
    // back before the first event must return here; without a baseline the
    // parameter would keep whatever the last fired event left behind, and a
    // loop or a rewind would start from the wrong value.
    baseline_ = value;
    settled_value_ = value;
    count_ = 0;
    cursor_ = 0;
    in_ramp_ = false;
    ramp_start_ = 0;
    ramp_end_ = 0;
    ramp_from_ = value;
    ramp_to_ = value;
  }

  /**
   * Schedule a linear move to `target`, beginning at `start_sample` and lasting
   * `duration_samples`.
   *
   * A duration of zero is a step: the value changes at `start_sample` with no
   * interpolation. A start in the past is clamped to `now` so a late command is
   * still heard rather than discarded.
   *
   * @return false if the queue is full; the event is dropped and counted.
   */
  bool ScheduleRamp(float target, uint64_t start_sample, uint64_t duration_samples,
                    uint64_t now) {
    const uint64_t start = start_sample < now ? now : start_sample;

    // A new command supersedes anything queued at or after its start.
    TruncateFrom(start);

    if (count_ >= kMaxEvents) {
      ++dropped_;
      return false;
    }

    events_[count_].start = start;
    events_[count_].end = start + duration_samples;
    events_[count_].target = target;
    ++count_;
    return true;
  }

  /** Convenience: an instantaneous change at a sample position. */
  bool ScheduleStep(float target, uint64_t at_sample, uint64_t now) {
    return ScheduleRamp(target, at_sample, 0, now);
  }

  /**
   * Value at an absolute sample position.
   *
   * Call with non-decreasing positions. Activates any events whose start has
   * arrived, then interpolates the active ramp.
   */
  float ValueAt(uint64_t sample_position) {
    // Drain every event that has come due.
    //
    // Given the replacement semantics above, two events can never share a start
    // sample — scheduling at S discards anything already queued at or after S —
    // and ValueAt is called for every sample, so in practice at most one event
    // comes due per call. This loop is therefore defensive rather than
    // load-bearing, and the test suite does not claim to exercise it: a
    // mutation to `if` passes. It is kept because it is the correct shape if
    // the replacement rule is ever relaxed to allow stacked events.
    while (cursor_ < count_ && sample_position >= events_[cursor_].start) {
      const Event& e = events_[cursor_];

      // Begin from whatever is in force right now, so an event that interrupts
      // a ramp continues from the value reached rather than jumping back.
      ramp_from_ = InstantaneousValue(sample_position);
      ramp_start_ = e.start;
      ramp_end_ = e.end;
      ramp_to_ = e.target;

      if (e.end > e.start) {
        in_ramp_ = true;
      } else {
        in_ramp_ = false;
        settled_value_ = e.target;
      }
      ++cursor_;
    }

    if (!in_ramp_) return settled_value_;

    if (sample_position >= ramp_end_) {
      in_ramp_ = false;
      settled_value_ = ramp_to_;
      return settled_value_;
    }

    return Interpolate(sample_position);
  }

  /**
   * Re-seat the cursor at an absolute position, without consuming audio.
   *
   * For seeking, looping and offline renders that begin part-way in. ValueAt is
   * a forward-only cursor, so jumping the play head backwards would otherwise
   * leave it pointing past the events it is about to need.
   *
   * The resulting value is what the TIMELINE says belongs at that position, not
   * whatever the play head happened to be holding: every event starting at or
   * before it is applied in order, so seeking to the middle of a ramp yields
   * the interpolated value at that point. That is what makes a render starting
   * at sample N identical to one that played through to N.
   */
  void SeekTo(uint64_t position) {
    cursor_ = 0;
    in_ramp_ = false;
    settled_value_ = baseline_;

    while (cursor_ < count_ && position >= events_[cursor_].start) {
      const Event& e = events_[cursor_];
      ramp_from_ = InstantaneousValue(position <= e.start ? position : e.start);
      ramp_start_ = e.start;
      ramp_end_ = e.end;
      ramp_to_ = e.target;
      if (e.end > e.start) {
        in_ramp_ = true;
      } else {
        in_ramp_ = false;
        settled_value_ = e.target;
      }
      ++cursor_;
    }

    if (in_ramp_ && position >= ramp_end_) {
      in_ramp_ = false;
      settled_value_ = ramp_to_;
    }
  }

  /** Whether a ramp is in flight or events remain queued. */
  bool HasScheduledEvents() const { return in_ramp_ || cursor_ < count_; }

  /** The value with no motion applied — the settled target. */
  float CurrentValue() const { return settled_value_; }

  /** Events queued but not yet reached. */
  size_t PendingCount() const { return count_ - cursor_; }

  /**
   * Events refused because the queue was full.
   *
   * Non-zero means automation was lost. Surfaced rather than swallowed, on the
   * same principle as the recorder's overrun counter.
   */
  size_t DroppedEventCount() const { return dropped_; }

  void ClearDroppedCount() { dropped_ = 0; }

private:
  struct Event {
    uint64_t start = 0;
    uint64_t end = 0;
    float target = 0.0f;
  };

  float Interpolate(uint64_t t) const {
    const double span = static_cast<double>(ramp_end_ - ramp_start_);
    const double progress = static_cast<double>(t - ramp_start_) / span;
    return ramp_from_ + static_cast<float>(progress) * (ramp_to_ - ramp_from_);
  }

  /** Value in force at `t` before any pending activation is applied. */
  float InstantaneousValue(uint64_t t) const {
    if (!in_ramp_) return settled_value_;
    if (t <= ramp_start_) return ramp_from_;
    if (t >= ramp_end_) return ramp_to_;
    return Interpolate(t);
  }

  /** Drop queued events starting at or after `from`, compacting the queue. */
  void TruncateFrom(uint64_t from) {
    size_t kept = cursor_;
    for (size_t i = cursor_; i < count_; ++i) {
      if (events_[i].start < from) {
        events_[kept++] = events_[i];
      }
    }
    count_ = kept;

    // Compact so the queue cannot fill with consumed events during a long run.
    if (cursor_ > 0) {
      for (size_t i = cursor_; i < count_; ++i) {
        events_[i - cursor_] = events_[i];
      }
      count_ -= cursor_;
      cursor_ = 0;
    }
  }

  std::array<Event, kMaxEvents> events_{};
  size_t count_ = 0;
  size_t cursor_ = 0;
  size_t dropped_ = 0;

  bool in_ramp_ = false;
  uint64_t ramp_start_ = 0;
  uint64_t ramp_end_ = 0;
  float ramp_from_ = 0.0f;
  float ramp_to_ = 0.0f;
  float baseline_ = 0.0f;
  float settled_value_ = 0.0f;
};

/**
 * Parameters the engine can automate.
 *
 * The scheduler is parameter-agnostic; this enumerates what is currently wired
 * to it. Application granularity differs by stage and is documented per
 * parameter in mastering-engine.h — the scheduler is sample-accurate in every
 * case, but a stage that only accepts a value per block can only apply it per
 * block.
 */
enum class AutomatableParam : int {
  MasterGainDb = 0,
  LimiterThresholdDb = 1,
  Count = 2,
};

}  // namespace EchoSoundLab
