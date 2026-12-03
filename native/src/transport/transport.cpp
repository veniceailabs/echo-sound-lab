#include "echo/transport/transport.h"

#include <algorithm>

namespace EchoSoundLab::Transport {

Transport::Transport(double sample_rate)
    : sample_rate_(sample_rate > 0.0 ? sample_rate : 48000.0) {}

// ── Clock membership ────────────────────────────────────────────────────────

bool Transport::AddClock(SyncedClock* clock) {
  if (clock == nullptr) return false;
  if (std::find(clocks_.begin(), clocks_.end(), clock) != clocks_.end()) return false;
  clocks_.push_back(clock);
  // Seek it on arrival. A clock that joins mid-session and is left at its own
  // position would make ClocksAgree false immediately, and worse, would look
  // like a drift bug rather than a registration one.
  clock->SeekClock(position_);
  return true;
}

bool Transport::RemoveClock(SyncedClock* clock) {
  auto it = std::find(clocks_.begin(), clocks_.end(), clock);
  if (it == clocks_.end()) return false;
  clocks_.erase(it);
  return true;
}

bool Transport::ClocksAgree() const {
  for (const SyncedClock* c : clocks_) {
    if (c->GetClock() != position_) return false;
  }
  return true;
}

const char* Transport::FirstDisagreeingClock() const {
  for (const SyncedClock* c : clocks_) {
    if (c->GetClock() != position_) return c->ClockName();
  }
  return nullptr;
}

void Transport::SeekClocks(uint64_t position) {
  for (SyncedClock* c : clocks_) c->SeekClock(position);
}

// ── State ───────────────────────────────────────────────────────────────────

void Transport::Play() {
  if (state_ != State::Stopped) return;  // already rolling; not a restart
  start_position_ = position_;
  if (pre_roll_ > 0) {
    const uint64_t from = position_ >= pre_roll_ ? position_ - pre_roll_ : 0;
    Seek(from);
  }
  loop_count_ = 0;
  state_ = State::Playing;
}

void Transport::Record() {
  if (state_ == State::Recording) return;
  if (state_ == State::Playing) {
    // Dropping into record while already rolling. The play head must not move:
    // punching in is precisely the case where a jump would be wrong.
    state_ = State::Recording;
    return;
  }
  start_position_ = position_;
  if (pre_roll_ > 0) {
    const uint64_t from = position_ >= pre_roll_ ? position_ - pre_roll_ : 0;
    Seek(from);
  }
  loop_count_ = 0;
  state_ = State::Recording;
}

void Transport::Stop() { state_ = State::Stopped; }

void Transport::StopAndReturn() {
  state_ = State::Stopped;
  Seek(start_position_);
}

// ── Position ────────────────────────────────────────────────────────────────

void Transport::Seek(uint64_t position) {
  position_ = position;
  SeekClocks(position_);
}

void Transport::SeekSeconds(double seconds) {
  if (seconds <= 0.0) {
    Seek(0);
    return;
  }
  Seek(static_cast<uint64_t>(seconds * sample_rate_ + 0.5));
}

void Transport::SetSampleRate(double sample_rate) {
  if (sample_rate > 0.0) sample_rate_ = sample_rate;
}

void Transport::Rewind() {
  state_ = State::Stopped;
  loop_count_ = 0;
  start_position_ = 0;
  Seek(0);
}

// ── Loop and punch ──────────────────────────────────────────────────────────

bool Transport::SetLoop(uint64_t start, uint64_t end) {
  // An empty or inverted region would spin on zero samples or run backwards.
  // Refuse it here, where there is somewhere to report it, rather than in the
  // audio callback, where there is not.
  if (end <= start) return false;
  loop_start_ = start;
  loop_end_ = end;
  return true;
}

void Transport::SetLoopEnabled(bool enabled) { loop_enabled_ = enabled; }

bool Transport::SetPunch(uint64_t start, uint64_t end) {
  if (end <= start) return false;
  punch_start_ = start;
  punch_end_ = end;
  return true;
}

void Transport::SetPunchEnabled(bool enabled) { punch_enabled_ = enabled; }

bool Transport::IsRecordingAt(uint64_t position) const {
  if (state_ != State::Recording) return false;
  if (!IsPunchEnabled()) return true;
  return position >= punch_start_ && position < punch_end_;
}

// ── Driving audio ───────────────────────────────────────────────────────────

Segment Transport::PlanSegment(size_t requested) const {
  Segment s;
  s.start = position_;
  s.recording = IsRecordingAt(position_);
  if (state_ == State::Stopped || requested == 0) return s;  // length stays 0

  size_t length = requested;
  bool wraps = false;

  if (IsLoopEnabled() && position_ < loop_end_) {
    // Only clip when the play head is inside the region. A head parked past
    // the loop end is not in the loop and must not be yanked into it; that
    // would make "enable loop" a seek, which it is not.
    const uint64_t remaining = loop_end_ - position_;
    if (remaining <= static_cast<uint64_t>(length)) {
      length = static_cast<size_t>(remaining);
      wraps = true;
    }
  }

  // A punch boundary also splits the block: the samples on either side are
  // captured differently, so handing them over as one run would force the
  // caller to record across an edge it cannot see.
  if (state_ == State::Recording && IsPunchEnabled()) {
    const uint64_t edge = s.recording ? punch_end_ : punch_start_;
    if (position_ < edge) {
      const uint64_t to_edge = edge - position_;
      if (to_edge < static_cast<uint64_t>(length)) {
        length = static_cast<size_t>(to_edge);
        wraps = false;  // a punch edge is not a jump; the head keeps going
      }
    }
  }

  s.length = length;
  s.wraps_after = wraps;
  return s;
}

void Transport::AdvanceSegment(const Segment& segment) {
  if (segment.length == 0 && !segment.wraps_after) return;

  position_ = segment.start + segment.length;

  if (segment.wraps_after && IsLoopEnabled()) {
    position_ = loop_start_;
    ++loop_count_;
    // Only here do the slaves need telling. Through a normal block each one
    // advanced by exactly the samples it processed and is already correct;
    // re-seating every automation timeline every callback would be work with
    // nothing to show for it.
    SeekClocks(position_);
  }
}

}  // namespace EchoSoundLab::Transport
