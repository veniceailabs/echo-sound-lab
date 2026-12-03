#include <napi.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "echo/graph/audio-graph.h"
#include "echo/plugin/au-host.h"

// Exposes AudioGraph to JavaScript, together with a small set of node types
// whose behaviour is exactly known. Routing and delay compensation are graph
// properties, so they can only be tested with nodes that do something
// predictable -- a node with mysterious DSP inside would make an alignment
// failure indistinguishable from a processing difference.

namespace {

using EchoSoundLab::Graph::Node;

/** Emits a caller-supplied buffer. The graph's source of audio. */
class SourceNode : public Node {
public:
  explicit SourceNode(size_t channels) : channels_(channels) {}

  void SetBuffer(size_t channel, const float* data, size_t n) {
    if (channel >= data_.size()) data_.resize(channel + 1);
    data_[channel].assign(data, data + n);
  }

  // Prepare means "about to start playing", so the read position returns to the
  // beginning. Leaving it where it was made a re-prepared graph read past the
  // end of its own buffer and emit silence, which looked like a routing fault.
  void Prepare(double, size_t) override { read_pos_ = 0; }

  void Process(float* const* channels, size_t num_channels, size_t num_samples) override {
    for (size_t c = 0; c < num_channels; ++c) {
      const std::vector<float>* src = (c < data_.size()) ? &data_[c] : nullptr;
      for (size_t i = 0; i < num_samples; ++i) {
        const size_t idx = read_pos_ + i;
        channels[c][i] = (src && idx < src->size()) ? (*src)[idx] : 0.0f;
      }
    }
    read_pos_ += num_samples;
  }

  void Reset() override { read_pos_ = 0; }
  const char* TypeName() const override { return "source"; }

private:
  size_t channels_;
  std::vector<std::vector<float>> data_;
  size_t read_pos_ = 0;
};

/** Applies a fixed linear gain. */
class GainNode : public Node {
public:
  explicit GainNode(float gain) : gain_(gain) {}
  void Process(float* const* channels, size_t num_channels, size_t num_samples) override {
    for (size_t c = 0; c < num_channels; ++c) {
      for (size_t i = 0; i < num_samples; ++i) channels[c][i] *= gain_;
    }
  }
  void SetGain(float g) { gain_ = g; }
  const char* TypeName() const override { return "gain"; }

private:
  float gain_;
};

/**
 * Delays by a declared number of samples and reports that as its latency.
 *
 * This is the node that makes delay compensation testable: it stands in for any
 * real processor with lookahead. If the graph compensates correctly, inserting
 * one of these on a parallel path changes nothing about the summed result.
 */
class LatencyNode : public Node {
public:
  explicit LatencyNode(size_t latency) : latency_(latency) {}

  void Prepare(double, size_t) override {
    line_.assign(4, std::vector<float>(std::max<size_t>(1, latency_), 0.0f));
    pos_ = 0;
  }

  void Process(float* const* channels, size_t num_channels, size_t num_samples) override {
    if (latency_ == 0) return;
    if (line_.size() < num_channels) line_.resize(num_channels, std::vector<float>(latency_, 0.0f));
    size_t pos = pos_;
    for (size_t c = 0; c < num_channels; ++c) {
      pos = pos_;
      std::vector<float>& l = line_[c];
      for (size_t i = 0; i < num_samples; ++i) {
        const float out = l[pos];
        l[pos] = channels[c][i];
        pos = (pos + 1) % l.size();
        channels[c][i] = out;
      }
    }
    pos_ = pos;
  }

  size_t GetLatencySamples() const override { return latency_; }
  void Reset() override {
    for (auto& l : line_) std::fill(l.begin(), l.end(), 0.0f);
    pos_ = 0;
  }
  const char* TypeName() const override { return "latency"; }

private:
  size_t latency_;
  std::vector<std::vector<float>> line_;
  size_t pos_ = 0;
};

/** Passes audio through untouched. Used as a summing bus. */
class BusNode : public Node {
public:
  void Process(float* const*, size_t, size_t) override {}
  const char* TypeName() const override { return "bus"; }
};

/**
 * A hosted Audio Unit, as a graph node.
 *
 * The point of this class is that it declares the PLUGIN's latency as its own.
 * The graph's existing compensation machinery then aligns everything else --
 * there is no separate delay-compensation subsystem for plugins, because a
 * plugin's latency is just graph latency.
 *
 * A plugin that fails to render passes its input through untouched rather than
 * emitting silence or garbage. One bad plugin degrades a mix; it does not
 * destroy the session.
 */
class PluginNode : public Node {
public:
  bool Load(const std::string& identifier, double sr, size_t block, size_t channels) {
    return host_.Load(identifier, sr, block, channels);
  }
  EchoSoundLab::Plugin::AudioUnitHost& Host() { return host_; }

  void Prepare(double, size_t) override {}

  void Process(float* const* channels, size_t num_channels, size_t num_samples) override {
    if (!host_.IsLoaded()) return;
    if (!host_.Process(channels, num_channels, num_samples)) {
      ++render_failures_;
    }
  }

  // Latency is captured when the plugin loads, so it stays stable for the
  // lifetime of a prepared graph. A plugin that changes its latency mid-render
  // would silently invalidate every compensating delay already computed.
  size_t GetLatencySamples() const override { return latency_; }
  void CaptureLatency() { latency_ = host_.GetLatencySamples(); }
  size_t RenderFailures() const { return render_failures_; }

  const char* TypeName() const override { return "plugin"; }

private:
  EchoSoundLab::Plugin::AudioUnitHost host_;
  size_t latency_ = 0;
  size_t render_failures_ = 0;
};

/** Inverts polarity. Makes null tests trivial to express. */
class InvertNode : public Node {
public:
  void Process(float* const* channels, size_t num_channels, size_t num_samples) override {
    for (size_t c = 0; c < num_channels; ++c) {
      for (size_t i = 0; i < num_samples; ++i) channels[c][i] = -channels[c][i];
    }
  }
  const char* TypeName() const override { return "invert"; }
};

}  // namespace

class AudioGraphWrapper : public Napi::ObjectWrap<AudioGraphWrapper> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "AudioGraph",
        {
            InstanceMethod("addSource", &AudioGraphWrapper::AddSource),
            InstanceMethod("addGain", &AudioGraphWrapper::AddGain),
            InstanceMethod("addLatency", &AudioGraphWrapper::AddLatency),
            InstanceMethod("addBus", &AudioGraphWrapper::AddBus),
            InstanceMethod("addInvert", &AudioGraphWrapper::AddInvert),
            InstanceMethod("addPlugin", &AudioGraphWrapper::AddPlugin),
            InstanceMethod("pluginSetParameter", &AudioGraphWrapper::PluginSetParameter),
            InstanceMethod("pluginGetParameters", &AudioGraphWrapper::PluginGetParameters),
            InstanceMethod("pluginSaveState", &AudioGraphWrapper::PluginSaveState),
            InstanceMethod("pluginRestoreState", &AudioGraphWrapper::PluginRestoreState),
            InstanceMethod("pluginLastError", &AudioGraphWrapper::PluginLastError),
            InstanceMethod("pluginRenderFailures", &AudioGraphWrapper::PluginRenderFailures),
            InstanceMethod("setSourceBuffer", &AudioGraphWrapper::SetSourceBuffer),
            InstanceMethod("connect", &AudioGraphWrapper::ConnectNodes),
            InstanceMethod("send", &AudioGraphWrapper::AddSend),
            InstanceMethod("setSendGain", &AudioGraphWrapper::SetSendGain),
            InstanceMethod("getSendGain", &AudioGraphWrapper::GetSendGain),
            InstanceMethod("setSendEnabled", &AudioGraphWrapper::SetSendEnabled),
            InstanceMethod("isSendEnabled", &AudioGraphWrapper::IsSendEnabled),
            InstanceMethod("setSendTap", &AudioGraphWrapper::SetSendTap),
            InstanceMethod("getSendTap", &AudioGraphWrapper::GetSendTap),
            InstanceMethod("setFader", &AudioGraphWrapper::SetFader),
            InstanceMethod("getFader", &AudioGraphWrapper::GetFader),
            InstanceMethod("setPan", &AudioGraphWrapper::SetPan),
            InstanceMethod("getPan", &AudioGraphWrapper::GetPan),
            InstanceMethod("setMuted", &AudioGraphWrapper::SetMuted),
            InstanceMethod("isMuted", &AudioGraphWrapper::IsMuted),
            InstanceMethod("setBypassed", &AudioGraphWrapper::SetBypassed),
            InstanceMethod("isBypassed", &AudioGraphWrapper::IsBypassed),
            InstanceMethod("automateNode", &AudioGraphWrapper::AutomateNode),
            InstanceMethod("automateSend", &AudioGraphWrapper::AutomateSend),
            InstanceMethod("getNodeParam", &AudioGraphWrapper::GetNodeParam),
            InstanceMethod("getSendParam", &AudioGraphWrapper::GetSendParam),
            InstanceMethod("getSampleClock", &AudioGraphWrapper::GetSampleClock),
            InstanceMethod("setSampleClock", &AudioGraphWrapper::SetSampleClock),
            InstanceMethod("droppedAutomationEvents", &AudioGraphWrapper::DroppedAutomation),
            InstanceMethod("disconnect", &AudioGraphWrapper::DisconnectNodes),
            InstanceMethod("setOutput", &AudioGraphWrapper::SetOutput),
            InstanceMethod("prepare", &AudioGraphWrapper::Prepare),
            InstanceMethod("process", &AudioGraphWrapper::Process),
            InstanceMethod("reset", &AudioGraphWrapper::Reset),
            InstanceMethod("getLatencySamples", &AudioGraphWrapper::GetLatency),
            InstanceMethod("getNodeLatency", &AudioGraphWrapper::GetNodeLatency),
            InstanceMethod("getEdgeDelay", &AudioGraphWrapper::GetEdgeDelay),
            InstanceMethod("getProcessOrder", &AudioGraphWrapper::GetProcessOrder),
            InstanceMethod("nodeCount", &AudioGraphWrapper::NodeCount),
            InstanceMethod("maxBlockSize", &AudioGraphWrapper::MaxBlockSize),
        });
    exports.Set("AudioGraph", func);
    return exports;
  }

  AudioGraphWrapper(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<AudioGraphWrapper>(info) {
    size_t channels = 2;
    if (info.Length() > 0 && info[0].IsNumber()) {
      const int64_t c = info[0].As<Napi::Number>().Int64Value();
      if (c > 0) channels = static_cast<size_t>(c);
    }
    channels_ = channels;
    graph_ = std::make_unique<EchoSoundLab::Graph::AudioGraph>(channels);
  }

private:
  std::unique_ptr<EchoSoundLab::Graph::AudioGraph> graph_;
  std::vector<SourceNode*> sources_;
  std::vector<EchoSoundLab::Graph::NodeId> source_ids_;
  std::map<EchoSoundLab::Graph::NodeId, PluginNode*> plugins_;
  std::string plugin_last_error_;
  size_t channels_ = 2;

  Napi::Value AddSource(const Napi::CallbackInfo& info) {
    auto node = std::make_unique<SourceNode>(channels_);
    SourceNode* raw = node.get();
    const auto id = graph_->AddNode(std::move(node));
    sources_.push_back(raw);
    source_ids_.push_back(id);
    return Napi::Number::New(info.Env(), id);
  }

  Napi::Value AddGain(const Napi::CallbackInfo& info) {
    const float g = (info.Length() > 0 && info[0].IsNumber())
        ? info[0].As<Napi::Number>().FloatValue() : 1.0f;
    return Napi::Number::New(info.Env(), graph_->AddNode(std::make_unique<GainNode>(g)));
  }

  Napi::Value AddLatency(const Napi::CallbackInfo& info) {
    size_t l = 0;
    if (info.Length() > 0 && info[0].IsNumber()) {
      const int64_t v = info[0].As<Napi::Number>().Int64Value();
      if (v > 0) l = static_cast<size_t>(v);
    }
    return Napi::Number::New(info.Env(), graph_->AddNode(std::make_unique<LatencyNode>(l)));
  }

  Napi::Value AddBus(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), graph_->AddNode(std::make_unique<BusNode>()));
  }

  Napi::Value AddInvert(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), graph_->AddNode(std::make_unique<InvertNode>()));
  }

  /**
   * addPlugin(identifier, [sampleRate], [blockSize]) -> nodeId, or null.
   *
   * Returns null rather than throwing when a plugin will not load: a missing
   * or broken plugin is an ordinary condition when reopening someone else's
   * session, not an exceptional one.
   */
  Napi::Value AddPlugin(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsString()) {
      Napi::TypeError::New(env, "addPlugin(identifier, [sampleRate], [blockSize])")
          .ThrowAsJavaScriptException();
      return env.Null();
    }
    const std::string id = info[0].As<Napi::String>().Utf8Value();
    const double sr = (info.Length() > 1 && info[1].IsNumber())
        ? info[1].As<Napi::Number>().DoubleValue() : 48000.0;
    size_t block = 512;
    if (info.Length() > 2 && info[2].IsNumber()) {
      const int64_t b = info[2].As<Napi::Number>().Int64Value();
      if (b > 0) block = size_t(b);
    }

    auto node = std::make_unique<PluginNode>();
    if (!node->Load(id, sr, block, channels_)) {
      plugin_last_error_ = node->Host().LastError();
      return env.Null();
    }
    node->CaptureLatency();
    PluginNode* raw = node.get();
    const auto nodeId = graph_->AddNode(std::move(node));
    plugins_[nodeId] = raw;
    return Napi::Number::New(env, nodeId);
  }

  PluginNode* PluginAt(const Napi::Value& v) {
    const auto it = plugins_.find(Id(v));
    return it == plugins_.end() ? nullptr : it->second;
  }

  Napi::Value PluginSetParameter(const Napi::CallbackInfo& info) {
    PluginNode* p = PluginAt(info[0]);
    if (!p) return Napi::Boolean::New(info.Env(), false);
    return Napi::Boolean::New(info.Env(),
        p->Host().SetParameter(uint32_t(info[1].As<Napi::Number>().Int64Value()),
                               info[2].As<Napi::Number>().FloatValue()));
  }

  Napi::Value PluginGetParameters(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    PluginNode* p = PluginAt(info[0]);
    if (!p) return env.Null();
    const auto params = p->Host().GetParameters();
    Napi::Array arr = Napi::Array::New(env, params.size());
    for (size_t i = 0; i < params.size(); ++i) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("id", Napi::Number::New(env, params[i].id));
      o.Set("name", Napi::String::New(env, params[i].name));
      o.Set("min", Napi::Number::New(env, params[i].minValue));
      o.Set("max", Napi::Number::New(env, params[i].maxValue));
      o.Set("default", Napi::Number::New(env, params[i].defaultValue));
      arr.Set(uint32_t(i), o);
    }
    return arr;
  }

  Napi::Value PluginSaveState(const Napi::CallbackInfo& info) {
    PluginNode* p = PluginAt(info[0]);
    if (!p) return info.Env().Null();
    std::string blob;
    if (!p->Host().SaveState(blob)) return info.Env().Null();
    return Napi::Buffer<char>::Copy(info.Env(), blob.data(), blob.size());
  }

  Napi::Value PluginRestoreState(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    PluginNode* p = PluginAt(info[0]);
    if (!p || info.Length() < 2 || !info[1].IsBuffer()) {
      return Napi::Boolean::New(env, false);
    }
    auto buf = info[1].As<Napi::Buffer<char>>();
    return Napi::Boolean::New(env,
        p->Host().RestoreState(std::string(buf.Data(), buf.Length())));
  }

  Napi::Value PluginLastError(const Napi::CallbackInfo& info) {
    PluginNode* p = info.Length() > 0 ? PluginAt(info[0]) : nullptr;
    return Napi::String::New(info.Env(), p ? p->Host().LastError() : plugin_last_error_);
  }

  Napi::Value PluginRenderFailures(const Napi::CallbackInfo& info) {
    PluginNode* p = PluginAt(info[0]);
    return Napi::Number::New(info.Env(), p ? double(p->RenderFailures()) : 0.0);
  }

  Napi::Value SetSourceBuffer(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsNumber() || !info[1].IsNumber() || !info[2].IsTypedArray()) {
      Napi::TypeError::New(env, "setSourceBuffer(nodeId, channel, Float32Array)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const auto id = static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value());
    const size_t ch = static_cast<size_t>(info[1].As<Napi::Number>().Int64Value());
    Napi::Float32Array arr = info[2].As<Napi::Float32Array>();

    for (size_t i = 0; i < source_ids_.size(); ++i) {
      if (source_ids_[i] == id) {
        sources_[i]->SetBuffer(ch, arr.Data(), arr.ElementLength());
        return env.Undefined();
      }
    }
    Napi::RangeError::New(env, "not a source node").ThrowAsJavaScriptException();
    return env.Undefined();
  }

  Napi::Value ConnectNodes(const Napi::CallbackInfo& info) {
    if (info.Length() < 2) return Napi::Boolean::New(info.Env(), false);
    return Napi::Boolean::New(info.Env(),
        graph_->Connect(static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value()),
                        static_cast<EchoSoundLab::Graph::NodeId>(info[1].As<Napi::Number>().Int64Value())));
  }

  Napi::Value DisconnectNodes(const Napi::CallbackInfo& info) {
    if (info.Length() < 2) return Napi::Boolean::New(info.Env(), false);
    return Napi::Boolean::New(info.Env(),
        graph_->Disconnect(static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value()),
                           static_cast<EchoSoundLab::Graph::NodeId>(info[1].As<Napi::Number>().Int64Value())));
  }

  static EchoSoundLab::Graph::NodeId Id(const Napi::Value& v) {
    return static_cast<EchoSoundLab::Graph::NodeId>(v.As<Napi::Number>().Int64Value());
  }

  /**
   * send(from, to, { gain, tap: 'pre'|'post', enabled })
   *
   * A send is an edge. Made explicit here so callers describe routing in the
   * graph rather than in metadata that something else has to interpret.
   */
  Napi::Value AddSend(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
      Napi::TypeError::New(env, "send(from, to, [options])").ThrowAsJavaScriptException();
      return env.Null();
    }
    float gain = 1.0f;
    auto tap = EchoSoundLab::Graph::SendTap::PostFader;
    bool enabled = true;

    if (info.Length() > 2 && info[2].IsObject()) {
      Napi::Object o = info[2].As<Napi::Object>();
      if (o.Has("gain")) gain = o.Get("gain").As<Napi::Number>().FloatValue();
      if (o.Has("enabled")) enabled = o.Get("enabled").As<Napi::Boolean>().Value();
      if (o.Has("tap")) {
        const std::string t = o.Get("tap").As<Napi::String>().Utf8Value();
        if (t == "pre") tap = EchoSoundLab::Graph::SendTap::PreFader;
        else if (t == "post") tap = EchoSoundLab::Graph::SendTap::PostFader;
        else {
          Napi::TypeError::New(env, "tap must be 'pre' or 'post'").ThrowAsJavaScriptException();
          return env.Null();
        }
      }
    }
    return Napi::Boolean::New(env, graph_->Connect(Id(info[0]), Id(info[1]), gain, tap, enabled));
  }

  Napi::Value SetSendGain(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetEdgeGain(Id(info[0]), Id(info[1]), info[2].As<Napi::Number>().FloatValue()));
  }
  Napi::Value GetSendGain(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), graph_->GetEdgeGain(Id(info[0]), Id(info[1])));
  }
  Napi::Value SetSendEnabled(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetEdgeEnabled(Id(info[0]), Id(info[1]), info[2].As<Napi::Boolean>().Value()));
  }
  Napi::Value IsSendEnabled(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), graph_->IsEdgeEnabled(Id(info[0]), Id(info[1])));
  }
  Napi::Value SetSendTap(const Napi::CallbackInfo& info) {
    const std::string t = info[2].As<Napi::String>().Utf8Value();
    auto tap = (t == "pre") ? EchoSoundLab::Graph::SendTap::PreFader
                            : EchoSoundLab::Graph::SendTap::PostFader;
    return Napi::Boolean::New(info.Env(), graph_->SetEdgeTap(Id(info[0]), Id(info[1]), tap));
  }
  Napi::Value GetSendTap(const Napi::CallbackInfo& info) {
    const auto tap = graph_->GetEdgeTap(Id(info[0]), Id(info[1]));
    return Napi::String::New(info.Env(),
        tap == EchoSoundLab::Graph::SendTap::PreFader ? "pre" : "post");
  }
  Napi::Value SetFader(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetNodeFader(Id(info[0]), info[1].As<Napi::Number>().FloatValue()));
  }
  Napi::Value GetFader(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), graph_->GetNodeFader(Id(info[0])));
  }

  static bool NodeParamFrom(const std::string& n, EchoSoundLab::Graph::NodeParam& out) {
    using P = EchoSoundLab::Graph::NodeParam;
    if (n == "fader") { out = P::Fader; return true; }
    if (n == "pan") { out = P::Pan; return true; }
    if (n == "mute") { out = P::Mute; return true; }
    if (n == "bypass") { out = P::Bypass; return true; }
    return false;
  }
  static bool EdgeParamFrom(const std::string& n, EchoSoundLab::Graph::EdgeParam& out) {
    using P = EchoSoundLab::Graph::EdgeParam;
    if (n == "level") { out = P::SendLevel; return true; }
    if (n == "enable") { out = P::SendEnable; return true; }
    return false;
  }

  Napi::Value SetPan(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetNodePan(Id(info[0]), info[1].As<Napi::Number>().FloatValue()));
  }
  Napi::Value GetPan(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), graph_->GetNodePan(Id(info[0])));
  }
  Napi::Value SetMuted(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetNodeMuted(Id(info[0]), info[1].As<Napi::Boolean>().Value()));
  }
  Napi::Value IsMuted(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), graph_->IsNodeMuted(Id(info[0])));
  }
  Napi::Value SetBypassed(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        graph_->SetNodeBypassed(Id(info[0]), info[1].As<Napi::Boolean>().Value()));
  }
  Napi::Value IsBypassed(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), graph_->IsNodeBypassed(Id(info[0])));
  }

  /** automateNode(id, 'fader'|'pan'|'mute'|'bypass', target, atSample, [durationSamples]) */
  Napi::Value AutomateNode(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 4) {
      Napi::TypeError::New(env, "automateNode(id, param, target, atSample, [duration])")
          .ThrowAsJavaScriptException();
      return env.Null();
    }
    EchoSoundLab::Graph::NodeParam p;
    if (!NodeParamFrom(info[1].As<Napi::String>().Utf8Value(), p)) {
      Napi::TypeError::New(env, "param must be fader, pan, mute or bypass")
          .ThrowAsJavaScriptException();
      return env.Null();
    }
    const float target = info[2].As<Napi::Number>().FloatValue();
    const uint64_t at = static_cast<uint64_t>(info[3].As<Napi::Number>().Int64Value());
    uint64_t dur = 0;
    if (info.Length() > 4 && info[4].IsNumber()) {
      dur = static_cast<uint64_t>(info[4].As<Napi::Number>().Int64Value());
    }
    return Napi::Boolean::New(env, graph_->ScheduleNodeRamp(Id(info[0]), p, target, at, dur));
  }

  /** automateSend(from, to, 'level'|'enable', target, atSample, [durationSamples]) */
  Napi::Value AutomateSend(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 5) {
      Napi::TypeError::New(env, "automateSend(from, to, param, target, atSample, [duration])")
          .ThrowAsJavaScriptException();
      return env.Null();
    }
    EchoSoundLab::Graph::EdgeParam p;
    if (!EdgeParamFrom(info[2].As<Napi::String>().Utf8Value(), p)) {
      Napi::TypeError::New(env, "param must be level or enable").ThrowAsJavaScriptException();
      return env.Null();
    }
    const float target = info[3].As<Napi::Number>().FloatValue();
    const uint64_t at = static_cast<uint64_t>(info[4].As<Napi::Number>().Int64Value());
    uint64_t dur = 0;
    if (info.Length() > 5 && info[5].IsNumber()) {
      dur = static_cast<uint64_t>(info[5].As<Napi::Number>().Int64Value());
    }
    return Napi::Boolean::New(env,
        graph_->ScheduleEdgeRamp(Id(info[0]), Id(info[1]), p, target, at, dur));
  }

  Napi::Value GetNodeParam(const Napi::CallbackInfo& info) {
    EchoSoundLab::Graph::NodeParam p;
    if (!NodeParamFrom(info[1].As<Napi::String>().Utf8Value(), p)) return info.Env().Null();
    return Napi::Number::New(info.Env(), graph_->GetNodeParam(Id(info[0]), p));
  }
  Napi::Value GetSendParam(const Napi::CallbackInfo& info) {
    EchoSoundLab::Graph::EdgeParam p;
    if (!EdgeParamFrom(info[2].As<Napi::String>().Utf8Value(), p)) return info.Env().Null();
    return Napi::Number::New(info.Env(), graph_->GetEdgeParam(Id(info[0]), Id(info[1]), p));
  }
  Napi::Value GetSampleClock(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->GetSampleClock()));
  }
  Napi::Value SetSampleClock(const Napi::CallbackInfo& info) {
    graph_->SetSampleClock(static_cast<uint64_t>(info[0].As<Napi::Number>().Int64Value()));
    return info.Env().Undefined();
  }
  Napi::Value DroppedAutomation(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(),
        static_cast<double>(graph_->GetDroppedAutomationEventCount()));
  }

  Napi::Value SetOutput(const Napi::CallbackInfo& info) {
    if (info.Length() < 1) return Napi::Boolean::New(info.Env(), false);
    return Napi::Boolean::New(info.Env(),
        graph_->SetOutputNode(static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value())));
  }

  Napi::Value Prepare(const Napi::CallbackInfo& info) {
    const double sr = (info.Length() > 0 && info[0].IsNumber())
        ? info[0].As<Napi::Number>().DoubleValue() : 48000.0;
    size_t block = 512;
    if (info.Length() > 1 && info[1].IsNumber()) {
      const int64_t b = info[1].As<Napi::Number>().Int64Value();
      if (b > 0) block = static_cast<size_t>(b);
    }
    graph_->Prepare(sr, block);
    return info.Env().Undefined();
  }

  /**
   * Render `frames` samples, optionally in chunks of `blockSize`, and return
   * planar output. Chunking is exposed so a test can prove the result does not
   * depend on how the stream was divided.
   */
  Napi::Value Process(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "process(frames, [blockSize])").ThrowAsJavaScriptException();
      return env.Null();
    }
    const size_t frames = static_cast<size_t>(info[0].As<Napi::Number>().Int64Value());
    size_t block = frames;
    if (info.Length() > 1 && info[1].IsNumber()) {
      const int64_t b = info[1].As<Napi::Number>().Int64Value();
      if (b > 0) block = static_cast<size_t>(b);
    }
    // The graph refuses a block larger than it was prepared for, so a caller
    // asking for more frames in one go would otherwise get silence with no
    // indication why. Chunk to the prepared maximum instead: this convenience
    // layer exists precisely so a caller need not track that.
    const size_t max_block = graph_->GetMaxBlockSize();
    if (max_block > 0 && block > max_block) block = max_block;
    if (block == 0) block = 1;

    std::vector<Napi::Float32Array> out;
    std::vector<float*> ptrs(channels_);
    for (size_t c = 0; c < channels_; ++c) {
      out.push_back(Napi::Float32Array::New(env, frames));
    }

    std::vector<std::vector<float>> scratch(channels_, std::vector<float>(block, 0.0f));
    std::vector<float*> scratch_ptrs(channels_);
    for (size_t c = 0; c < channels_; ++c) scratch_ptrs[c] = scratch[c].data();

    for (size_t off = 0; off < frames; off += block) {
      const size_t n = std::min(block, frames - off);
      graph_->Process(scratch_ptrs.data(), channels_, n);
      for (size_t c = 0; c < channels_; ++c) {
        std::memcpy(out[c].Data() + off, scratch[c].data(), n * sizeof(float));
      }
    }

    Napi::Array result = Napi::Array::New(env, channels_);
    for (size_t c = 0; c < channels_; ++c) result.Set(uint32_t(c), out[c]);
    return result;
  }

  Napi::Value Reset(const Napi::CallbackInfo& info) {
    graph_->Reset();
    return info.Env().Undefined();
  }

  Napi::Value GetLatency(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->GetLatencySamples()));
  }

  Napi::Value GetNodeLatency(const Napi::CallbackInfo& info) {
    const auto id = static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value());
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->GetNodeLatency(id)));
  }

  Napi::Value GetEdgeDelay(const Napi::CallbackInfo& info) {
    const auto a = static_cast<EchoSoundLab::Graph::NodeId>(info[0].As<Napi::Number>().Int64Value());
    const auto b = static_cast<EchoSoundLab::Graph::NodeId>(info[1].As<Napi::Number>().Int64Value());
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->GetEdgeDelay(a, b)));
  }

  Napi::Value GetProcessOrder(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    const auto order = graph_->GetProcessOrder();
    Napi::Array arr = Napi::Array::New(env, order.size());
    for (size_t i = 0; i < order.size(); ++i) arr.Set(uint32_t(i), Napi::Number::New(env, order[i]));
    return arr;
  }

  Napi::Value MaxBlockSize(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->GetMaxBlockSize()));
  }

  Napi::Value NodeCount(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(graph_->NodeCount()));
  }
};

Napi::Object InitAudioGraph(Napi::Env env, Napi::Object exports) {
  return AudioGraphWrapper::Init(env, exports);
}
