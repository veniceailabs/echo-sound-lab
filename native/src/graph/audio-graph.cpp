#include "echo/graph/audio-graph.h"

#include <algorithm>
#include <cstring>
#include <cmath>
#include <queue>
#include <unordered_set>

namespace EchoSoundLab::Graph {

AudioGraph::AudioGraph(size_t num_channels)
    : num_channels_(num_channels == 0 ? 1 : num_channels) {}

AudioGraph::~AudioGraph() = default;

NodeId AudioGraph::AddNode(std::unique_ptr<Node> node, const std::string& name) {
  if (!node) return kInvalidNode;
  const NodeId id = static_cast<NodeId>(nodes_.size());
  Entry e;
  e.node = std::move(node);
  e.automation[static_cast<size_t>(NodeParam::Fader)].ResetTo(1.0f);
  e.automation[static_cast<size_t>(NodeParam::Pan)].ResetTo(0.0f);
  e.automation[static_cast<size_t>(NodeParam::Mute)].ResetTo(0.0f);
  e.automation[static_cast<size_t>(NodeParam::Bypass)].ResetTo(0.0f);
  e.name = name.empty() ? (std::string(e.node->TypeName()) + "#" + std::to_string(id)) : name;
  nodes_.push_back(std::move(e));
  prepared_ = false;
  return id;
}

Node* AudioGraph::GetNode(NodeId id) const {
  if (id >= nodes_.size()) return nullptr;
  return nodes_[id].node.get();
}

const std::string& AudioGraph::GetNodeName(NodeId id) const {
  if (id >= nodes_.size()) return empty_name_;
  return nodes_[id].name;
}

/**
 * Depth-first reachability from `to`. If `from` is reachable, adding the edge
 * from -> to closes a loop.
 *
 * Rejecting at connect time is deliberate. A cycle discovered during processing
 * is either an infinite loop or a silently truncated path, and neither is
 * something a mix engineer should have to diagnose by ear.
 */
bool AudioGraph::WouldCycle(NodeId from, NodeId to) const {
  if (from == to) return true;
  std::vector<bool> seen(nodes_.size(), false);
  std::vector<NodeId> stack{to};
  while (!stack.empty()) {
    const NodeId cur = stack.back();
    stack.pop_back();
    if (cur == from) return true;
    if (cur >= nodes_.size() || seen[cur]) continue;
    seen[cur] = true;
    for (const Edge& e : edges_) {
      if (e.from == cur) stack.push_back(e.to);
    }
  }
  return false;
}

bool AudioGraph::Connect(NodeId from, NodeId to, float gain, SendTap tap, bool enabled) {
  if (from >= nodes_.size() || to >= nodes_.size()) return false;
  for (const Edge& e : edges_) {
    if (e.from == from && e.to == to) return false;  // already connected
  }
  if (WouldCycle(from, to)) return false;
  if (!std::isfinite(gain)) return false;

  Edge e;
  e.from = from;
  e.to = to;
  e.gain = gain;
  e.tap = tap;
  e.enabled = enabled;
  e.automation[static_cast<size_t>(EdgeParam::SendLevel)].ResetTo(gain);
  e.automation[static_cast<size_t>(EdgeParam::SendEnable)].ResetTo(enabled ? 1.0f : 0.0f);
  edges_.push_back(std::move(e));
  prepared_ = false;
  return true;
}

AudioGraph::Edge* AudioGraph::FindEdge(NodeId from, NodeId to) {
  for (Edge& e : edges_) {
    if (e.from == from && e.to == to) return &e;
  }
  return nullptr;
}

const AudioGraph::Edge* AudioGraph::FindEdge(NodeId from, NodeId to) const {
  for (const Edge& e : edges_) {
    if (e.from == from && e.to == to) return &e;
  }
  return nullptr;
}

// Send parameters are runtime values. They change what is summed, never the
// topology or the latency, so none of them invalidates Prepare().

bool AudioGraph::SetEdgeGain(NodeId from, NodeId to, float gain) {
  if (!std::isfinite(gain)) return false;
  Edge* e = FindEdge(from, to);
  if (!e) return false;
  e->gain = gain;
  e->automation[static_cast<size_t>(EdgeParam::SendLevel)].ResetTo(gain);
  return true;
}

float AudioGraph::GetEdgeGain(NodeId from, NodeId to) const {
  const Edge* e = FindEdge(from, to);
  return e ? e->gain : 0.0f;
}

bool AudioGraph::SetEdgeEnabled(NodeId from, NodeId to, bool enabled) {
  Edge* e = FindEdge(from, to);
  if (!e) return false;
  e->enabled = enabled;
  e->automation[static_cast<size_t>(EdgeParam::SendEnable)].ResetTo(enabled ? 1.0f : 0.0f);
  return true;
}

bool AudioGraph::IsEdgeEnabled(NodeId from, NodeId to) const {
  const Edge* e = FindEdge(from, to);
  return e ? e->enabled : false;
}

bool AudioGraph::SetEdgeTap(NodeId from, NodeId to, SendTap tap) {
  Edge* e = FindEdge(from, to);
  if (!e) return false;
  e->tap = tap;
  return true;
}

SendTap AudioGraph::GetEdgeTap(NodeId from, NodeId to) const {
  const Edge* e = FindEdge(from, to);
  return e ? e->tap : SendTap::PostFader;
}

bool AudioGraph::SetNodeFader(NodeId id, float gain) {
  if (id >= nodes_.size() || !std::isfinite(gain)) return false;
  nodes_[id].fader = gain;
  // Setting a parameter directly clears its timeline: a direct set is an
  // operator action that supersedes whatever was scheduled, not a value that
  // the next automation event should ramp away from.
  nodes_[id].automation[static_cast<size_t>(NodeParam::Fader)].ResetTo(gain);
  return true;
}

float AudioGraph::GetNodeFader(NodeId id) const {
  if (id >= nodes_.size()) return 0.0f;
  return nodes_[id].fader;
}

bool AudioGraph::Disconnect(NodeId from, NodeId to) {
  const auto it = std::find_if(edges_.begin(), edges_.end(), [&](const Edge& e) {
    return e.from == from && e.to == to;
  });
  if (it == edges_.end()) return false;
  edges_.erase(it);
  prepared_ = false;
  return true;
}

bool AudioGraph::SetOutputNode(NodeId id) {
  if (id >= nodes_.size()) return false;
  output_node_ = id;
  prepared_ = false;
  return true;
}

/** Kahn's algorithm: a node becomes ready once every node feeding it has run. */
void AudioGraph::ComputeOrder() {
  order_.clear();
  const size_t n = nodes_.size();
  std::vector<size_t> in_degree(n, 0);
  for (const Edge& e : edges_) in_degree[e.to]++;

  std::queue<NodeId> ready;
  for (NodeId i = 0; i < n; ++i) {
    if (in_degree[i] == 0) ready.push(i);
  }
  while (!ready.empty()) {
    const NodeId cur = ready.front();
    ready.pop();
    order_.push_back(cur);
    for (const Edge& e : edges_) {
      if (e.from != cur) continue;
      if (--in_degree[e.to] == 0) ready.push(e.to);
    }
  }
  // Connect() rejects cycles, so every node must be ordered. If that ever fails
  // the graph is inconsistent and processing it would be undefined.
  if (order_.size() != n) order_.clear();
}

/**
 * Latency accounting and delay compensation.
 *
 * Each node's output latency is the longest path reaching it plus its own
 * latency. Any input arriving earlier than that longest path is delayed by the
 * difference, so every input to a node is time-aligned before it is summed.
 * This is what stops a dry path and a lookahead-processed path from combing
 * when they meet.
 */
void AudioGraph::ComputeLatencies() {
  for (Entry& e : nodes_) {
    e.latency = e.node->GetLatencySamples();
    e.output_latency = 0;
  }

  for (const NodeId id : order_) {
    size_t longest_input = 0;
    for (const Edge& e : edges_) {
      if (e.to != id) continue;
      longest_input = std::max(longest_input, nodes_[e.from].output_latency);
    }
    for (Edge& e : edges_) {
      if (e.to != id) continue;
      e.delay_samples = longest_input - nodes_[e.from].output_latency;
    }
    nodes_[id].output_latency = longest_input + nodes_[id].latency;
  }

  total_latency_ = (output_node_ < nodes_.size()) ? nodes_[output_node_].output_latency : 0;
}

void AudioGraph::AllocateBuffers(size_t max_block_size) {
  for (Entry& e : nodes_) {
    e.buffer.assign(num_channels_, std::vector<float>(max_block_size, 0.0f));
    e.pre_buffer.assign(num_channels_, std::vector<float>(max_block_size, 0.0f));
    e.curve.assign(static_cast<size_t>(NodeParam::Count),
                   std::vector<float>(max_block_size, 0.0f));
  }
  for (Edge& e : edges_) {
    e.write_pos = 0;
    e.curve.assign(max_block_size, 0.0f);
    e.enable_curve.assign(max_block_size, 0.0f);
    if (e.delay_samples == 0) {
      e.delay_line.clear();
      continue;
    }
    e.delay_line.assign(num_channels_, std::vector<float>(e.delay_samples, 0.0f));
  }
}

void AudioGraph::Prepare(double sample_rate, size_t max_block_size) {
  sample_rate_ = sample_rate > 0.0 ? sample_rate : 48000.0;
  max_block_size_ = max_block_size == 0 ? 1 : max_block_size;

  for (Entry& e : nodes_) e.node->Prepare(sample_rate_, max_block_size_);

  ComputeOrder();
  ComputeLatencies();
  AllocateBuffers(max_block_size_);
  prepared_ = !order_.empty() || nodes_.empty();
}

void AudioGraph::Process(float* const* output, size_t num_channels, size_t num_samples) {
  if (!prepared_ || num_samples == 0 || num_samples > max_block_size_) return;

  const size_t ch = std::min(num_channels, num_channels_);
  const uint64_t block_start = sample_clock_;

  // AUTOMATION IS EVALUATED ONCE PER SAMPLE, NOT ONCE PER CHANNEL.
  //
  // ValueAt is a forward-only cursor over the timeline, so it must be advanced
  // exactly once per sample position. Calling it inside a per-channel loop
  // would advance it N times per sample and read a different point of the ramp
  // for each channel -- which is both wrong and a stereo image that drifts.
  // The values are therefore rendered into a curve first and then applied.
  for (Entry& entry : nodes_) {
    for (size_t p = 0; p < static_cast<size_t>(NodeParam::Count); ++p) {
      ParameterAutomation& a = entry.automation[p];
      std::vector<float>& curve = entry.curve[p];
      for (size_t i = 0; i < num_samples; ++i) curve[i] = a.ValueAt(block_start + i);
    }
    // The settled values follow the timeline, so a caller reading them back
    // sees what the audio actually did.
    entry.fader = entry.curve[static_cast<size_t>(NodeParam::Fader)][num_samples - 1];
    entry.pan = entry.curve[static_cast<size_t>(NodeParam::Pan)][num_samples - 1];
    entry.muted = entry.curve[static_cast<size_t>(NodeParam::Mute)][num_samples - 1] >= 0.5f;
    entry.bypassed = entry.curve[static_cast<size_t>(NodeParam::Bypass)][num_samples - 1] >= 0.5f;
  }
  for (Edge& e : edges_) {
    ParameterAutomation& lvl = e.automation[static_cast<size_t>(EdgeParam::SendLevel)];
    ParameterAutomation& en = e.automation[static_cast<size_t>(EdgeParam::SendEnable)];
    for (size_t i = 0; i < num_samples; ++i) {
      e.curve[i] = lvl.ValueAt(block_start + i);
      e.enable_curve[i] = en.ValueAt(block_start + i);
    }
    e.gain = e.curve[num_samples - 1];
    e.enabled = e.enable_curve[num_samples - 1] >= 0.5f;
  }

  for (const NodeId id : order_) {
    Entry& entry = nodes_[id];

    // Sum every input into this node's working buffer, each through its own
    // compensating delay so all inputs describe the same instant.
    for (size_t c = 0; c < num_channels_; ++c) {
      std::fill(entry.buffer[c].begin(), entry.buffer[c].begin() + num_samples, 0.0f);
    }

    for (Edge& e : edges_) {
      if (e.to != id) continue;
      Entry& src = nodes_[e.from];

      // A send taps either side of its source's fader. Pre-fader is the
      // source's own output; post-fader is that output after the fader.
      const auto& src_buf = (e.tap == SendTap::PreFader) ? src.pre_buffer : src.buffer;

      for (size_t c = 0; c < num_channels_; ++c) {
        const float* in = src_buf[c].data();
        float* dst = entry.buffer[c].data();

        // A disabled send contributes nothing, but its delay line keeps
        // tracking the source. Letting the line go stale would make the send
        // spit out old audio the moment it was re-enabled.
        const float* gain_curve = e.curve.data();
        const float* enable_curve = e.enable_curve.data();

        if (e.delay_samples == 0) {
          for (size_t i = 0; i < num_samples; ++i) {
            const float g = (enable_curve[i] >= 0.5f) ? gain_curve[i] : 0.0f;
            dst[i] += in[i] * g;
          }
          continue;
        }
        std::vector<float>& line = e.delay_line[c];
        const size_t len = line.size();
        size_t pos = e.write_pos;
        for (size_t i = 0; i < num_samples; ++i) {
          const float delayed = line[pos];
          line[pos] = in[i];
          pos = (pos + 1) % len;
          const float g = (enable_curve[i] >= 0.5f) ? gain_curve[i] : 0.0f;
          dst[i] += delayed * g;
        }
        // Advance the shared write position once per edge, after the last
        // channel, so all channels of an edge stay in step.
        if (c + 1 == num_channels_) e.write_pos = pos;
      }
    }

    // Gather planar pointers for the node's in-place processing. A bypassed
    // node passes its input through untouched; its declared latency is
    // deliberately unchanged, because dropping it would re-time every other
    // path the instant a bypass button was pressed.
    if (!entry.bypassed) {
      std::vector<float*> planes(num_channels_);
      for (size_t c = 0; c < num_channels_; ++c) planes[c] = entry.buffer[c].data();
      entry.node->Process(planes.data(), num_channels_, num_samples);
    }

    // The node's output is the pre-fader signal; fader, pan and mute then
    // produce the post-fader signal. Both are kept so either send tap is
    // available. All three are read per sample from their timelines.
    const float* fader_curve = entry.curve[static_cast<size_t>(NodeParam::Fader)].data();
    const float* pan_curve = entry.curve[static_cast<size_t>(NodeParam::Pan)].data();
    const float* mute_curve = entry.curve[static_cast<size_t>(NodeParam::Mute)].data();

    for (size_t c = 0; c < num_channels_; ++c) {
      std::memcpy(entry.pre_buffer[c].data(), entry.buffer[c].data(),
                  num_samples * sizeof(float));
      float* b = entry.buffer[c].data();
      for (size_t i = 0; i < num_samples; ++i) {
        // Balance law: unity at centre, attenuating the far side without ever
        // boosting the near one.
        float pan_gain = 1.0f;
        if (num_channels_ >= 2) {
          const float pan = pan_curve[i];
          if (c == 0 && pan > 0.0f) pan_gain = 1.0f - pan;
          else if (c == 1 && pan < 0.0f) pan_gain = 1.0f + pan;
        }
        const float mute_gain = (mute_curve[i] >= 0.5f) ? 0.0f : 1.0f;
        b[i] *= fader_curve[i] * pan_gain * mute_gain;
      }
    }
  }

  sample_clock_ += num_samples;

  if (output_node_ < nodes_.size()) {
    Entry& out = nodes_[output_node_];
    for (size_t c = 0; c < ch; ++c) {
      std::memcpy(output[c], out.buffer[c].data(), num_samples * sizeof(float));
    }
  } else {
    for (size_t c = 0; c < ch; ++c) {
      std::fill(output[c], output[c] + num_samples, 0.0f);
    }
  }
}

void AudioGraph::Reset() {
  sample_clock_ = 0;
  for (Entry& e : nodes_) {
    for (size_t p = 0; p < static_cast<size_t>(NodeParam::Count); ++p) {
      e.automation[p].SeekTo(0);
    }
  }
  for (Edge& e : edges_) {
    for (size_t p = 0; p < static_cast<size_t>(EdgeParam::Count); ++p) {
      e.automation[p].SeekTo(0);
    }
  }
  for (Entry& e : nodes_) {
    e.node->Reset();
    for (auto& buf : e.buffer) std::fill(buf.begin(), buf.end(), 0.0f);
    for (auto& buf : e.pre_buffer) std::fill(buf.begin(), buf.end(), 0.0f);
  }
  for (Edge& e : edges_) {
    for (auto& line : e.delay_line) std::fill(line.begin(), line.end(), 0.0f);
    e.write_pos = 0;
  }
}

size_t AudioGraph::GetNodeLatency(NodeId id) const {
  if (id >= nodes_.size()) return 0;
  return nodes_[id].output_latency;
}

size_t AudioGraph::GetEdgeDelay(NodeId from, NodeId to) const {
  for (const Edge& e : edges_) {
    if (e.from == from && e.to == to) return e.delay_samples;
  }
  return 0;
}


// ── node parameters ─────────────────────────────────────────────────────────

bool AudioGraph::SetNodePan(NodeId id, float pan) {
  if (id >= nodes_.size() || !std::isfinite(pan)) return false;
  nodes_[id].pan = std::max(-1.0f, std::min(1.0f, pan));
  nodes_[id].automation[static_cast<size_t>(NodeParam::Pan)].ResetTo(nodes_[id].pan);
  return true;
}

float AudioGraph::GetNodePan(NodeId id) const {
  if (id >= nodes_.size()) return 0.0f;
  return nodes_[id].pan;
}

bool AudioGraph::SetNodeMuted(NodeId id, bool muted) {
  if (id >= nodes_.size()) return false;
  nodes_[id].muted = muted;
  nodes_[id].automation[static_cast<size_t>(NodeParam::Mute)].ResetTo(muted ? 1.0f : 0.0f);
  return true;
}

bool AudioGraph::IsNodeMuted(NodeId id) const {
  if (id >= nodes_.size()) return false;
  return nodes_[id].muted;
}

bool AudioGraph::SetNodeBypassed(NodeId id, bool bypassed) {
  if (id >= nodes_.size()) return false;
  nodes_[id].bypassed = bypassed;
  nodes_[id].automation[static_cast<size_t>(NodeParam::Bypass)].ResetTo(bypassed ? 1.0f : 0.0f);
  return true;
}

bool AudioGraph::IsNodeBypassed(NodeId id) const {
  if (id >= nodes_.size()) return false;
  return nodes_[id].bypassed;
}

// ── automation ──────────────────────────────────────────────────────────────

bool AudioGraph::ScheduleNodeRamp(NodeId id, NodeParam param, float target,
                                  uint64_t at_sample, uint64_t duration_samples) {
  if (id >= nodes_.size() || param >= NodeParam::Count) return false;
  if (!std::isfinite(target)) return false;
  return nodes_[id].automation[static_cast<size_t>(param)]
      .ScheduleRamp(target, at_sample, duration_samples, sample_clock_);
}

bool AudioGraph::ScheduleNodeStep(NodeId id, NodeParam param, float target,
                                  uint64_t at_sample) {
  return ScheduleNodeRamp(id, param, target, at_sample, 0);
}

bool AudioGraph::ScheduleEdgeRamp(NodeId from, NodeId to, EdgeParam param, float target,
                                  uint64_t at_sample, uint64_t duration_samples) {
  if (param >= EdgeParam::Count || !std::isfinite(target)) return false;
  Edge* e = FindEdge(from, to);
  if (!e) return false;
  return e->automation[static_cast<size_t>(param)]
      .ScheduleRamp(target, at_sample, duration_samples, sample_clock_);
}

bool AudioGraph::ScheduleEdgeStep(NodeId from, NodeId to, EdgeParam param, float target,
                                  uint64_t at_sample) {
  return ScheduleEdgeRamp(from, to, param, target, at_sample, 0);
}

float AudioGraph::GetNodeParam(NodeId id, NodeParam param) const {
  if (id >= nodes_.size() || param >= NodeParam::Count) return 0.0f;
  return nodes_[id].automation[static_cast<size_t>(param)].CurrentValue();
}

float AudioGraph::GetEdgeParam(NodeId from, NodeId to, EdgeParam param) const {
  const Edge* e = FindEdge(from, to);
  if (!e || param >= EdgeParam::Count) return 0.0f;
  return e->automation[static_cast<size_t>(param)].CurrentValue();
}

size_t AudioGraph::GetDroppedAutomationEventCount() const {
  size_t n = 0;
  for (const Entry& e : nodes_) {
    for (size_t p = 0; p < static_cast<size_t>(NodeParam::Count); ++p) {
      n += e.automation[p].DroppedEventCount();
    }
  }
  for (const Edge& e : edges_) {
    for (size_t p = 0; p < static_cast<size_t>(EdgeParam::Count); ++p) {
      n += e.automation[p].DroppedEventCount();
    }
  }
  return n;
}

void AudioGraph::SetSampleClock(uint64_t position) {
  sample_clock_ = position;
  // Every timeline is re-seated at the new position, so a seek produces the
  // value the timeline says belongs there rather than whatever the play head
  // happened to be holding.
  for (Entry& e : nodes_) {
    for (size_t p = 0; p < static_cast<size_t>(NodeParam::Count); ++p) {
      e.automation[p].SeekTo(position);
    }
  }
  for (Edge& e : edges_) {
    for (size_t p = 0; p < static_cast<size_t>(EdgeParam::Count); ++p) {
      e.automation[p].SeekTo(position);
    }
  }
}

}  // namespace EchoSoundLab::Graph
