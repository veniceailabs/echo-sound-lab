#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "echo/automation.h"

namespace EchoSoundLab::Graph {

using NodeId = uint32_t;
inline constexpr NodeId kInvalidNode = 0xFFFFFFFFu;

/**
 * @brief Where a send taps its source.
 *
 * PRE_FADER  before the source's fader, so the send level is independent of
 *            the fader. This is what a headphone cue or a parallel chain that
 *            must not follow the fader wants.
 * POST_FADER after the fader, so pulling the fader down takes the send with
 *            it. This is what a reverb send almost always wants, because
 *            otherwise muting a track leaves its reverb tail playing.
 *
 * The fader is a zero-latency gain, so the two taps have identical latency and
 * the choice never affects delay compensation.
 */
enum class SendTap {
  PostFader = 0,
  PreFader = 1,
};

/**
 * @brief Automatable parameters belonging to a node.
 *
 * Fader and Pan are continuous. Mute and Bypass are logical, driven by step
 * events and read as engaged at or above 0.5 -- they share the same timeline
 * machinery so a later Read/Write/Touch/Latch/Trim layer has one data model to
 * work against rather than two.
 */
enum class NodeParam {
  Fader = 0,
  Pan = 1,
  Mute = 2,
  Bypass = 3,
  Count = 4,
};

/** @brief Automatable parameters belonging to an edge, i.e. to a send. */
enum class EdgeParam {
  SendLevel = 0,
  SendEnable = 1,
  Count = 2,
};

/**
 * @brief One processing node in the audio graph.
 *
 * A node consumes its summed inputs and writes its outputs in place. It
 * declares its own latency so the graph can compensate for it; a node that
 * lies about its latency will pull its whole branch out of time, which is the
 * failure mode plugin delay compensation exists to prevent.
 */
class Node {
public:
  virtual ~Node() = default;

  /** @brief Called before processing with the final rate and maximum block. */
  virtual void Prepare(double sample_rate, size_t max_block_size) {
    (void)sample_rate;
    (void)max_block_size;
  }

  /**
   * @brief Process one block in place.
   * @param channels Planar channel pointers, already summed from all inputs.
   * @param num_channels Channel count.
   * @param num_samples Samples per channel; never more than max_block_size.
   */
  virtual void Process(float* const* channels, size_t num_channels, size_t num_samples) = 0;

  /** @brief Processing latency in samples. Constant after Prepare. */
  virtual size_t GetLatencySamples() const { return 0; }

  virtual void Reset() {}

  virtual const char* TypeName() const { return "node"; }
};

/**
 * @brief A routing graph of audio nodes with automatic delay compensation.
 *
 * WHAT THIS SOLVES
 *
 * The moment audio can travel more than one path to the same summing point,
 * latency stops being a single number and becomes a per-path property. A vocal
 * routed dry to the mix bus and also through a lookahead-limited parallel
 * compressor arrives twice, a few milliseconds apart, and sums into comb
 * filtering. Every serious DAW fixes this by delaying the shorter paths so all
 * paths reach a summing point together. That is plugin delay compensation, and
 * it is a property of the GRAPH, not of any one processor.
 *
 * The graph therefore owns three things a chain of processors cannot:
 *   * a topological order, so a node runs only after everything feeding it,
 *   * per-path latency accounting, and
 *   * the compensating delays that make parallel paths align.
 *
 * DETERMINISM
 *
 * Processing is deterministic and independent of block size: the same input
 * produces the same output whether it is pushed through in one call or in
 * sixty-four-sample chunks. That is asserted by test, because a graph whose
 * result depends on how the host happened to chop up the stream cannot be
 * used to render a mix reproducibly.
 */
class AudioGraph {
public:
  AudioGraph(size_t num_channels = 2);
  ~AudioGraph();

  /** @brief Add a node. Returns its id. The graph takes ownership. */
  NodeId AddNode(std::unique_ptr<Node> node, const std::string& name = "");

  /**
   * @brief Connect one node's output to another's input.
   *
   * This is also how a send is made: a send IS an edge, with a level and a tap
   * point. It is deliberately not UI metadata interpreted somewhere else -- a
   * send that does not live in the graph cannot take part in delay
   * compensation, and a parallel send through a latent processor would then
   * comb against the dry path.
   *
   * @return false if either id is unknown, if the edge already exists, or if
   *         the connection would create a cycle. A cycle is rejected at
   *         connect time rather than discovered during processing.
   */
  bool Connect(NodeId from, NodeId to, float gain = 1.0f,
               SendTap tap = SendTap::PostFader, bool enabled = true);

  bool Disconnect(NodeId from, NodeId to);

  // ── send parameters ──
  //
  // These are runtime values: changing them does not alter topology or
  // latency, so they take effect without re-preparing the graph.

  bool SetEdgeGain(NodeId from, NodeId to, float gain);
  float GetEdgeGain(NodeId from, NodeId to) const;

  bool SetEdgeEnabled(NodeId from, NodeId to, bool enabled);
  bool IsEdgeEnabled(NodeId from, NodeId to) const;

  bool SetEdgeTap(NodeId from, NodeId to, SendTap tap);
  SendTap GetEdgeTap(NodeId from, NodeId to) const;

  /**
   * @brief A node's fader, applied after its processing.
   *
   * Owned by the graph rather than by the node so that post-fader sends have a
   * defined tap point and so automation can reach it without reaching inside a
   * node implementation.
   */
  bool SetNodeFader(NodeId id, float gain);
  float GetNodeFader(NodeId id) const;

  /**
   * @brief Balance for a node, from -1 (left) through 0 (centre) to +1 (right).
   *
   * A balance law rather than a constant-power pan law: at centre both channels
   * pass at unity, and moving the control attenuates the far side without
   * boosting the near one. That is what a stereo track's control does in every
   * DAW, and it is the honest law for a node whose input is already stereo.
   * A constant-power mono pan belongs with a distinct mono-source concept,
   * which does not exist here yet.
   */
  bool SetNodePan(NodeId id, float pan);
  float GetNodePan(NodeId id) const;

  bool SetNodeMuted(NodeId id, bool muted);
  bool IsNodeMuted(NodeId id) const;

  /**
   * @brief Bypass a node's processing.
   *
   * Its declared latency is deliberately UNCHANGED while bypassed. Dropping the
   * latency would re-time every other path in the graph the moment a bypass
   * button was pressed, which is why hosts keep a bypassed plugin's delay in
   * the compensation.
   */
  bool SetNodeBypassed(NodeId id, bool bypassed);
  bool IsNodeBypassed(NodeId id) const;

  // ── automation ──
  //
  // Positions are absolute sample times on the graph's own clock, so a value is
  // determined by WHERE it is, not by how the stream was divided into
  // callbacks. Realtime and offline renders read the same timeline.

  bool ScheduleNodeRamp(NodeId id, NodeParam param, float target,
                        uint64_t at_sample, uint64_t duration_samples);
  bool ScheduleNodeStep(NodeId id, NodeParam param, float target, uint64_t at_sample);
  bool ScheduleEdgeRamp(NodeId from, NodeId to, EdgeParam param, float target,
                        uint64_t at_sample, uint64_t duration_samples);
  bool ScheduleEdgeStep(NodeId from, NodeId to, EdgeParam param, float target,
                        uint64_t at_sample);

  /** @brief Current value of an automated parameter, at the play head. */
  float GetNodeParam(NodeId id, NodeParam param) const;
  float GetEdgeParam(NodeId from, NodeId to, EdgeParam param) const;

  /** @brief Events dropped because a parameter's queue was full. */
  size_t GetDroppedAutomationEventCount() const;

  /** @brief The graph's play head, in samples. */
  uint64_t GetSampleClock() const { return sample_clock_; }

  /**
   * @brief Move the play head without processing.
   *
   * For seeking, looping and offline renders that start part-way in. Automation
   * is re-evaluated from the new position, so the same timeline yields the same
   * values wherever playback begins.
   */
  void SetSampleClock(uint64_t position);

  /** @brief Mark a node as a graph output. Its audio reaches the render. */
  bool SetOutputNode(NodeId id);
  NodeId GetOutputNode() const { return output_node_; }

  /**
   * @brief Resolve order, latencies and compensating delays.
   *
   * Must be called after the topology or any node's latency changes. Doing the
   * work here rather than per block keeps the processing path free of
   * allocation and graph traversal.
   */
  void Prepare(double sample_rate, size_t max_block_size);

  /**
   * @brief Process one block from the graph's source nodes to its output.
   * @param output Planar output buffers, written with the output node's audio.
   */
  void Process(float* const* output, size_t num_channels, size_t num_samples);

  void Reset();

  /** @brief Total latency from any source to the output node, in samples. */
  size_t GetLatencySamples() const { return total_latency_; }

  /** @brief Accumulated latency at a node's output, including compensation. */
  size_t GetNodeLatency(NodeId id) const;

  /** @brief Compensating delay inserted on one edge, in samples. */
  size_t GetEdgeDelay(NodeId from, NodeId to) const;

  size_t NodeCount() const { return nodes_.size(); }
  bool IsPrepared() const { return prepared_; }

  /**
   * @brief Largest block Process() will accept, as passed to Prepare().
   *
   * Process() refuses a larger block rather than overrunning its buffers.
   * Callers that do not control their block size should chunk to this.
   */
  size_t GetMaxBlockSize() const { return max_block_size_; }

  /** @brief Processing order, for tests and diagnostics. */
  std::vector<NodeId> GetProcessOrder() const { return order_; }

  Node* GetNode(NodeId id) const;
  const std::string& GetNodeName(NodeId id) const;

private:
  struct Edge {
    NodeId from;
    NodeId to;
    float gain = 1.0f;
    SendTap tap = SendTap::PostFader;
    bool enabled = true;
    // One timeline per automatable send parameter.
    ParameterAutomation automation[static_cast<size_t>(EdgeParam::Count)];
    std::vector<float> curve;   // per-sample values for the current block
    std::vector<float> enable_curve;
    size_t delay_samples = 0;
    // Ring buffer implementing that delay, one per channel.
    std::vector<std::vector<float>> delay_line;
    size_t write_pos = 0;
  };

  struct Entry {
    std::unique_ptr<Node> node;
    std::string name;
    size_t latency = 0;        // this node's own latency
    size_t output_latency = 0; // accumulated at its output
    float fader = 1.0f;
    float pan = 0.0f;
    bool muted = false;
    bool bypassed = false;
    ParameterAutomation automation[static_cast<size_t>(NodeParam::Count)];
    std::vector<std::vector<float>> curve;  // per-parameter values for the block
    std::vector<std::vector<float>> buffer;      // post-fader output
    std::vector<std::vector<float>> pre_buffer;  // output before the fader
  };

  Edge* FindEdge(NodeId from, NodeId to);
  const Edge* FindEdge(NodeId from, NodeId to) const;

  bool WouldCycle(NodeId from, NodeId to) const;
  void ComputeOrder();
  void ComputeLatencies();
  void AllocateBuffers(size_t max_block_size);

  size_t num_channels_;
  double sample_rate_ = 48000.0;
  size_t max_block_size_ = 0;
  bool prepared_ = false;

  std::vector<Entry> nodes_;
  std::vector<Edge> edges_;
  std::vector<NodeId> order_;
  NodeId output_node_ = kInvalidNode;
  size_t total_latency_ = 0;
  uint64_t sample_clock_ = 0;

  std::string empty_name_;
};

}  // namespace EchoSoundLab::Graph
