#include <napi.h>

#include <memory>
#include <string>
#include <vector>

#include "echo/transport/transport.h"

namespace {

using EchoSoundLab::Transport::Segment;
using EchoSoundLab::Transport::State;
using EchoSoundLab::Transport::SyncedClock;

const char* StateName(State s) {
  switch (s) {
    case State::Playing: return "playing";
    case State::Recording: return "recording";
    case State::Stopped: break;
  }
  return "stopped";
}

/**
 * A clock that lives in JavaScript.
 *
 * Both clocks the transport has to command -- the audio graph's and the
 * mastering engine's -- are reached from JS through their own wrappers, and
 * both now expose the same two methods. So rather than reaching across
 * translation units to unwrap each concrete type, this adapter speaks to
 * anything with `getSampleClock()` and `setSampleClock(n)`.
 *
 * THREADING. This calls into JS, so it belongs to the JS-driven path --
 * offline render, tests, and the control thread -- and must never be reached
 * from an audio callback. A native real-time host implements SyncedClock
 * directly in C++, which is why the interface is not defined in terms of this.
 */
class JsClock : public SyncedClock {
 public:
  JsClock(Napi::Env env, Napi::Object obj, std::string name)
      : name_(std::move(name)) {
    ref_ = Napi::Persistent(obj);
    get_ = Napi::Persistent(obj.Get("getSampleClock").As<Napi::Function>());
    set_ = Napi::Persistent(obj.Get("setSampleClock").As<Napi::Function>());
    (void)env;
  }

  void SeekClock(uint64_t position) override {
    set_.Call(ref_.Value(), {Napi::Number::New(ref_.Env(), static_cast<double>(position))});
  }

  uint64_t GetClock() const override {
    Napi::Value v = get_.Call(ref_.Value(), {});
    if (!v.IsNumber()) return 0;
    const double d = v.As<Napi::Number>().DoubleValue();
    return d > 0.0 ? static_cast<uint64_t>(d) : 0;
  }

  const char* ClockName() const override { return name_.c_str(); }

  bool Is(const Napi::Object& other) const { return ref_.Value() == other; }

 private:
  std::string name_;
  Napi::ObjectReference ref_;
  Napi::FunctionReference get_;
  mutable Napi::FunctionReference set_;
};

class TransportWrapper : public Napi::ObjectWrap<TransportWrapper> {
 public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "Transport", {
        InstanceMethod("addClock", &TransportWrapper::AddClock),
        InstanceMethod("removeClock", &TransportWrapper::RemoveClock),
        InstanceMethod("clockCount", &TransportWrapper::ClockCount),
        InstanceMethod("clocksAgree", &TransportWrapper::ClocksAgree),
        InstanceMethod("firstDisagreeingClock", &TransportWrapper::FirstDisagreeing),
        InstanceMethod("play", &TransportWrapper::Play),
        InstanceMethod("record", &TransportWrapper::Record),
        InstanceMethod("stop", &TransportWrapper::Stop),
        InstanceMethod("stopAndReturn", &TransportWrapper::StopAndReturn),
        InstanceMethod("rewind", &TransportWrapper::Rewind),
        InstanceMethod("getState", &TransportWrapper::GetState),
        InstanceMethod("isRolling", &TransportWrapper::IsRolling),
        InstanceMethod("isRecording", &TransportWrapper::IsRecording),
        InstanceMethod("getPosition", &TransportWrapper::GetPosition),
        InstanceMethod("getPositionSeconds", &TransportWrapper::GetPositionSeconds),
        InstanceMethod("getStartPosition", &TransportWrapper::GetStartPosition),
        InstanceMethod("seek", &TransportWrapper::Seek),
        InstanceMethod("seekSeconds", &TransportWrapper::SeekSeconds),
        InstanceMethod("getSampleRate", &TransportWrapper::GetSampleRate),
        InstanceMethod("setSampleRate", &TransportWrapper::SetSampleRate),
        InstanceMethod("setLoop", &TransportWrapper::SetLoop),
        InstanceMethod("setLoopEnabled", &TransportWrapper::SetLoopEnabled),
        InstanceMethod("isLoopEnabled", &TransportWrapper::IsLoopEnabled),
        InstanceMethod("getLoop", &TransportWrapper::GetLoop),
        InstanceMethod("getLoopCount", &TransportWrapper::GetLoopCount),
        InstanceMethod("setPunch", &TransportWrapper::SetPunch),
        InstanceMethod("setPunchEnabled", &TransportWrapper::SetPunchEnabled),
        InstanceMethod("isPunchEnabled", &TransportWrapper::IsPunchEnabled),
        InstanceMethod("getPunch", &TransportWrapper::GetPunch),
        InstanceMethod("isRecordingAt", &TransportWrapper::IsRecordingAt),
        InstanceMethod("setPreRoll", &TransportWrapper::SetPreRoll),
        InstanceMethod("getPreRoll", &TransportWrapper::GetPreRoll),
        InstanceMethod("setInputLatencySamples", &TransportWrapper::SetInputLatency),
        InstanceMethod("getInputLatencySamples", &TransportWrapper::GetInputLatency),
        InstanceMethod("compensatedTakeStart", &TransportWrapper::CompensatedTakeStart),
        InstanceMethod("planSegment", &TransportWrapper::PlanSegment),
        InstanceMethod("advanceSegment", &TransportWrapper::AdvanceSegment),
    });
    exports.Set("Transport", func);
    return exports;
  }

  explicit TransportWrapper(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<TransportWrapper>(info) {
    double sr = 48000.0;
    if (info.Length() > 0 && info[0].IsNumber()) sr = info[0].As<Napi::Number>().DoubleValue();
    t_ = std::make_unique<EchoSoundLab::Transport::Transport>(sr);
  }

 private:
  std::unique_ptr<EchoSoundLab::Transport::Transport> t_;
  std::vector<std::unique_ptr<JsClock>> js_clocks_;

  static uint64_t U64(const Napi::Value& v) {
    const double d = v.As<Napi::Number>().DoubleValue();
    return d > 0.0 ? static_cast<uint64_t>(d) : 0;
  }

  Napi::Value AddClock(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsObject()) {
      Napi::TypeError::New(env, "addClock(clock, name?) requires an object")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    Napi::Object obj = info[0].As<Napi::Object>();
    // A clock that cannot be commanded is not a clock. Refusing here means a
    // caller learns immediately, instead of at the first seek that silently
    // moved nothing.
    if (!obj.Get("getSampleClock").IsFunction() || !obj.Get("setSampleClock").IsFunction()) {
      Napi::TypeError::New(env, "addClock: object needs getSampleClock() and setSampleClock()")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    for (const auto& c : js_clocks_) {
      if (c->Is(obj)) return Napi::Boolean::New(env, false);
    }
    std::string name = "clock";
    if (info.Length() > 1 && info[1].IsString()) name = info[1].As<Napi::String>().Utf8Value();
    auto clock = std::make_unique<JsClock>(env, obj, name);
    const bool added = t_->AddClock(clock.get());
    if (added) js_clocks_.push_back(std::move(clock));
    return Napi::Boolean::New(env, added);
  }

  Napi::Value RemoveClock(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsObject()) return Napi::Boolean::New(env, false);
    Napi::Object obj = info[0].As<Napi::Object>();
    for (size_t i = 0; i < js_clocks_.size(); ++i) {
      if (js_clocks_[i]->Is(obj)) {
        t_->RemoveClock(js_clocks_[i].get());
        js_clocks_.erase(js_clocks_.begin() + static_cast<long>(i));
        return Napi::Boolean::New(env, true);
      }
    }
    return Napi::Boolean::New(env, false);
  }

  Napi::Value ClockCount(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetClockCount()));
  }
  Napi::Value ClocksAgree(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), t_->ClocksAgree());
  }
  Napi::Value FirstDisagreeing(const Napi::CallbackInfo& info) {
    const char* n = t_->FirstDisagreeingClock();
    if (n == nullptr) return info.Env().Null();
    return Napi::String::New(info.Env(), n);
  }

  Napi::Value Play(const Napi::CallbackInfo& info) { t_->Play(); return info.Env().Undefined(); }
  Napi::Value Record(const Napi::CallbackInfo& info) { t_->Record(); return info.Env().Undefined(); }
  Napi::Value Stop(const Napi::CallbackInfo& info) { t_->Stop(); return info.Env().Undefined(); }
  Napi::Value StopAndReturn(const Napi::CallbackInfo& info) { t_->StopAndReturn(); return info.Env().Undefined(); }
  Napi::Value Rewind(const Napi::CallbackInfo& info) { t_->Rewind(); return info.Env().Undefined(); }

  Napi::Value GetState(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), StateName(t_->GetState()));
  }
  Napi::Value IsRolling(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), t_->IsRolling());
  }
  Napi::Value IsRecording(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), t_->IsRecording());
  }
  Napi::Value GetPosition(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetPosition()));
  }
  Napi::Value GetPositionSeconds(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), t_->GetPositionSeconds());
  }
  Napi::Value GetStartPosition(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetStartPosition()));
  }

  Napi::Value Seek(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "seek(position) requires a number").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    t_->Seek(U64(info[0]));
    return env.Undefined();
  }
  Napi::Value SeekSeconds(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "seekSeconds(seconds) requires a number").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    t_->SeekSeconds(info[0].As<Napi::Number>().DoubleValue());
    return env.Undefined();
  }

  Napi::Value GetSampleRate(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), t_->GetSampleRate());
  }
  Napi::Value SetSampleRate(const Napi::CallbackInfo& info) {
    if (info.Length() > 0 && info[0].IsNumber()) t_->SetSampleRate(info[0].As<Napi::Number>().DoubleValue());
    return info.Env().Undefined();
  }

  Napi::Value SetLoop(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
      Napi::TypeError::New(env, "setLoop(start, end) requires two numbers").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    return Napi::Boolean::New(env, t_->SetLoop(U64(info[0]), U64(info[1])));
  }
  Napi::Value SetLoopEnabled(const Napi::CallbackInfo& info) {
    t_->SetLoopEnabled(info.Length() > 0 && info[0].ToBoolean().Value());
    return info.Env().Undefined();
  }
  Napi::Value IsLoopEnabled(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), t_->IsLoopEnabled());
  }
  Napi::Value GetLoop(const Napi::CallbackInfo& info) {
    Napi::Object o = Napi::Object::New(info.Env());
    o.Set("start", Napi::Number::New(info.Env(), static_cast<double>(t_->GetLoopStart())));
    o.Set("end", Napi::Number::New(info.Env(), static_cast<double>(t_->GetLoopEnd())));
    o.Set("enabled", Napi::Boolean::New(info.Env(), t_->IsLoopEnabled()));
    return o;
  }
  Napi::Value GetLoopCount(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetLoopCount()));
  }

  Napi::Value SetPunch(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
      Napi::TypeError::New(env, "setPunch(start, end) requires two numbers").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    return Napi::Boolean::New(env, t_->SetPunch(U64(info[0]), U64(info[1])));
  }
  Napi::Value SetPunchEnabled(const Napi::CallbackInfo& info) {
    t_->SetPunchEnabled(info.Length() > 0 && info[0].ToBoolean().Value());
    return info.Env().Undefined();
  }
  Napi::Value IsPunchEnabled(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), t_->IsPunchEnabled());
  }
  Napi::Value GetPunch(const Napi::CallbackInfo& info) {
    Napi::Object o = Napi::Object::New(info.Env());
    o.Set("start", Napi::Number::New(info.Env(), static_cast<double>(t_->GetPunchStart())));
    o.Set("end", Napi::Number::New(info.Env(), static_cast<double>(t_->GetPunchEnd())));
    o.Set("enabled", Napi::Boolean::New(info.Env(), t_->IsPunchEnabled()));
    return o;
  }
  Napi::Value IsRecordingAt(const Napi::CallbackInfo& info) {
    if (info.Length() < 1 || !info[0].IsNumber()) return Napi::Boolean::New(info.Env(), false);
    return Napi::Boolean::New(info.Env(), t_->IsRecordingAt(U64(info[0])));
  }

  Napi::Value SetPreRoll(const Napi::CallbackInfo& info) {
    if (info.Length() > 0 && info[0].IsNumber()) t_->SetPreRoll(U64(info[0]));
    return info.Env().Undefined();
  }
  Napi::Value GetPreRoll(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetPreRoll()));
  }
  Napi::Value SetInputLatency(const Napi::CallbackInfo& info) {
    if (info.Length() > 0 && info[0].IsNumber()) t_->SetInputLatencySamples(U64(info[0]));
    return info.Env().Undefined();
  }
  Napi::Value GetInputLatency(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(t_->GetInputLatencySamples()));
  }
  Napi::Value CompensatedTakeStart(const Napi::CallbackInfo& info) {
    const uint64_t at = (info.Length() > 0 && info[0].IsNumber()) ? U64(info[0]) : t_->GetPosition();
    return Napi::Number::New(info.Env(), static_cast<double>(t_->CompensatedTakeStart(at)));
  }

  Napi::Value PlanSegment(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    size_t n = 0;
    if (info.Length() > 0 && info[0].IsNumber()) {
      const double d = info[0].As<Napi::Number>().DoubleValue();
      if (d > 0.0) n = static_cast<size_t>(d);
    }
    const Segment s = t_->PlanSegment(n);
    Napi::Object o = Napi::Object::New(env);
    o.Set("start", Napi::Number::New(env, static_cast<double>(s.start)));
    o.Set("length", Napi::Number::New(env, static_cast<double>(s.length)));
    o.Set("wrapsAfter", Napi::Boolean::New(env, s.wraps_after));
    o.Set("recording", Napi::Boolean::New(env, s.recording));
    return o;
  }

  Napi::Value AdvanceSegment(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsObject()) {
      Napi::TypeError::New(env, "advanceSegment(segment) requires the object planSegment returned")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    Napi::Object o = info[0].As<Napi::Object>();
    Segment s;
    s.start = U64(o.Get("start"));
    s.length = static_cast<size_t>(o.Get("length").As<Napi::Number>().DoubleValue());
    s.wraps_after = o.Get("wrapsAfter").ToBoolean().Value();
    s.recording = o.Get("recording").ToBoolean().Value();
    t_->AdvanceSegment(s);
    return env.Undefined();
  }
};

}  // namespace

Napi::Object InitTransport(Napi::Env env, Napi::Object exports) {
  return TransportWrapper::Init(env, exports);
}
