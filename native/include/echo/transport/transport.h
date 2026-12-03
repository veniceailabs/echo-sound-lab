#pragma once

// The authoritative play head.
//
// Before this existed, Echo had three independent sample clocks -- the audio
// graph's, the mastering engine's, and the recorder's frame count -- and no
// agreement between them. Each was correct about itself and none of them could
// answer "where are we?", which is the one question a record path has to
// answer the same way at every stage. A take captured at 12.0 s has to land at
// sample 576000 on the same timeline the automation was written against, or
// every downstream stage inherits an offset nobody can see.
//
// So: one position, owned here, and the other clocks become slaves that are
// told where they are rather than each deciding for themselves.
//
// WHAT THIS IS NOT. There is no tempo, no bars, no beats, no time signature
// anywhere in this file. Echo's engine is sample-absolute throughout, and a
// musical grid is a real feature that would need real work; inventing a
// half-one here so the class looked complete would be worse than its absence.
// Pre-roll is measured in samples for the same reason -- it is not a count-in,
// because a count-in without tempo is meaningless.
//
// REAL-TIME SAFETY. Every method an audio callback can reach -- PlanSegment,
// AdvanceSegment, GetPosition, IsRecordingAt, GetState -- allocates nothing,
// locks nothing, and does no I/O. Slaves are stored in a vector that is only
// ever grown from the control thread, before playback.

#include <cstddef>
#include <cstdint>
#include <vector>

namespace EchoSoundLab::Transport {

/**
 * @brief Something that keeps a sample position and can be told to move it.
 *
 * The audio graph and the mastering engine each already had exactly this shape
 * before the transport existed; the interface names what they had in common
 * rather than imposing anything new on them.
 */
class SyncedClock {
 public:
  virtual ~SyncedClock() = default;

  /** @brief Move to an absolute sample position without processing audio. */
  virtual void SeekClock(uint64_t position) = 0;

  /** @brief Current absolute sample position. */
  virtual uint64_t GetClock() const = 0;

  /** @brief For diagnostics when clocks disagree. */
  virtual const char* ClockName() const = 0;
};

/** @brief Whether the transport is stopped, rolling, or rolling and recording. */
enum class State {
  Stopped,
  Playing,
  Recording,
};

/**
 * @brief One contiguous run of samples that can be processed without the play
 *        head jumping.
 *
 * A block that straddles the loop end cannot be processed in one go: the
 * samples after the boundary belong to the loop start, not to the position
 * after the end. Splitting is what makes looping sample-exact instead of
 * approximately right, and returning the split to the caller rather than
 * hiding it keeps the transport out of the business of owning buffers.
 */
struct Segment {
  uint64_t start = 0;      ///< absolute position of the first sample
  size_t length = 0;       ///< samples in this run; never more than requested
  bool wraps_after = false;  ///< the play head jumps to the loop start next
  bool recording = false;    ///< these samples are inside the record region
};

class Transport {
 public:
  explicit Transport(double sample_rate = 48000.0);

  // ── Clock membership ──────────────────────────────────────────────────────

  /**
   * @brief Put a clock under this transport's authority.
   *
   * The clock is seeked to the transport's current position immediately, so a
   * clock joining mid-session is never left behind at zero. Registering the
   * same clock twice is a no-op rather than an error -- a double registration
   * would otherwise mean two seeks and a plausible-looking result.
   */
  bool AddClock(SyncedClock* clock);
  bool RemoveClock(SyncedClock* clock);
  size_t GetClockCount() const { return clocks_.size(); }

  /**
   * @brief Whether every registered clock agrees with the transport.
   *
   * The whole point of the class, made checkable. If this is ever false, some
   * stage advanced on its own and the alignment guarantee is gone.
   */
  bool ClocksAgree() const;

  /** @brief Name of the first clock that disagrees, or nullptr. */
  const char* FirstDisagreeingClock() const;

  // ── Transport state ───────────────────────────────────────────────────────

  State GetState() const { return state_; }
  bool IsRolling() const { return state_ != State::Stopped; }
  bool IsRecording() const { return state_ == State::Recording; }

  /**
   * @brief Begin playback from the current position.
   *
   * If pre-roll is set, the play head is moved back by that many samples first,
   * so the material before the entry point is heard. Rolling while already
   * rolling is a no-op, not a restart.
   */
  void Play();

  /**
   * @brief Begin playback with recording armed.
   *
   * Recording is only ever *armed* here. Whether a given sample is actually
   * captured is decided by the punch region, which is why IsRecordingAt takes
   * a position rather than the class exposing a single bool.
   */
  void Record();

  /**
   * @brief Stop. The play head stays where it is.
   *
   * Deliberately not a return-to-zero: losing the position on stop is the
   * behaviour that makes people afraid to press the button.
   */
  void Stop();

  /** @brief Stop and return to the position playback last started from. */
  void StopAndReturn();

  // ── Position ──────────────────────────────────────────────────────────────

  uint64_t GetPosition() const { return position_; }
  double GetPositionSeconds() const { return static_cast<double>(position_) / sample_rate_; }

  /**
   * @brief Move the play head, propagating to every registered clock.
   *
   * Legal while rolling. Automation is re-evaluated from the new position by
   * each clock's own SeekTo, so the same timeline yields the same values
   * wherever playback resumes -- a property the graph already had and which
   * this must not break.
   */
  void Seek(uint64_t position);
  void SeekSeconds(double seconds);

  /** @brief Position playback last started from; where StopAndReturn goes. */
  uint64_t GetStartPosition() const { return start_position_; }

  double GetSampleRate() const { return sample_rate_; }
  void SetSampleRate(double sample_rate);

  // ── Loop ──────────────────────────────────────────────────────────────────

  /**
   * @brief Set the loop region. Rejected if empty or inverted.
   *
   * An end <= start would either spin forever on zero samples or run backwards;
   * both are refused at the setter rather than discovered in the callback.
   */
  bool SetLoop(uint64_t start, uint64_t end);
  void SetLoopEnabled(bool enabled);
  bool IsLoopEnabled() const { return loop_enabled_ && loop_end_ > loop_start_; }
  uint64_t GetLoopStart() const { return loop_start_; }
  uint64_t GetLoopEnd() const { return loop_end_; }
  /** @brief Loop passes completed since playback started. */
  uint64_t GetLoopCount() const { return loop_count_; }

  // ── Punch ─────────────────────────────────────────────────────────────────

  /** @brief Set the punch region: the only samples recording will capture. */
  bool SetPunch(uint64_t start, uint64_t end);
  void SetPunchEnabled(bool enabled);
  bool IsPunchEnabled() const { return punch_enabled_ && punch_end_ > punch_start_; }
  uint64_t GetPunchStart() const { return punch_start_; }
  uint64_t GetPunchEnd() const { return punch_end_; }

  /**
   * @brief Whether the sample at this position is captured.
   *
   * False whenever the transport is not recording. With punch disabled, true
   * everywhere while recording; with punch enabled, true only inside [start,
   * end).
   */
  bool IsRecordingAt(uint64_t position) const;

  // ── Pre-roll ──────────────────────────────────────────────────────────────

  /**
   * @brief Samples of lead-in before the entry point when rolling starts.
   *
   * Samples, not bars. See the note at the top of this file.
   */
  void SetPreRoll(uint64_t samples) { pre_roll_ = samples; }
  uint64_t GetPreRoll() const { return pre_roll_; }

  // ── Latency compensation for capture ──────────────────────────────────────

  /**
   * @brief Round-trip latency between the play head and a captured sample.
   *
   * A sample arriving at the callback was in the outside world this many
   * samples ago. Placing a take at the play head's value without subtracting
   * this puts every take late by exactly the round trip -- which is the same
   * class of error the PDC work already fixed inside the graph, reappearing at
   * the boundary where audio enters.
   */
  void SetInputLatencySamples(uint64_t samples) { input_latency_ = samples; }
  uint64_t GetInputLatencySamples() const { return input_latency_; }

  /**
   * @brief Where a take that began at `capture_position` truly starts.
   *
   * Clamped at zero: a take started within the latency of position zero cannot
   * be placed before the beginning of the timeline, and reporting a negative
   * position as a huge unsigned one is the bug this clamp exists to prevent.
   */
  uint64_t CompensatedTakeStart(uint64_t capture_position) const {
    return capture_position >= input_latency_ ? capture_position - input_latency_ : 0;
  }

  // ── Driving audio ─────────────────────────────────────────────────────────

  /**
   * @brief The next run of samples that can be processed in one piece.
   *
   * Never longer than requested, and never crossing the loop end. Returns a
   * zero-length segment when the transport is stopped, so a caller that
   * ignores state still renders silence rather than running the timeline.
   */
  Segment PlanSegment(size_t requested) const;

  /**
   * @brief Commit a planned segment: advance the play head and every clock.
   *
   * Clocks that advance by themselves during processing (the graph does, by
   * exactly the number of samples it was given) end up at the same place, so
   * this only re-seeks them when the play head jumps -- at a loop wrap. Seeking
   * them every block would be correct but would re-seat every automation
   * timeline on every callback, which is real work for no gain.
   */
  void AdvanceSegment(const Segment& segment);

  /** @brief Return to zero, stopped, loop counter cleared. Not a state reset. */
  void Rewind();

 private:
  void SeekClocks(uint64_t position);

  double sample_rate_;
  State state_ = State::Stopped;
  uint64_t position_ = 0;
  uint64_t start_position_ = 0;

  bool loop_enabled_ = false;
  uint64_t loop_start_ = 0;
  uint64_t loop_end_ = 0;
  uint64_t loop_count_ = 0;

  bool punch_enabled_ = false;
  uint64_t punch_start_ = 0;
  uint64_t punch_end_ = 0;

  uint64_t pre_roll_ = 0;
  uint64_t input_latency_ = 0;

  std::vector<SyncedClock*> clocks_;
};

}  // namespace EchoSoundLab::Transport
