#include <napi.h>
#include "echo/mastering-engine.h"
#include <vector>
#include <cstring>

class MasteringEngineWrapper : public Napi::ObjectWrap<MasteringEngineWrapper> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "MasteringEngine",
                                      {
                                          InstanceMethod("process", &MasteringEngineWrapper::Process),
                                          InstanceMethod("processStereo", &MasteringEngineWrapper::ProcessStereo),
                                          InstanceMethod("setLUFSTarget", &MasteringEngineWrapper::SetLUFSTarget),
                                          InstanceMethod("setSaturation", &MasteringEngineWrapper::SetSaturation),
                                          InstanceMethod("setLimiterThreshold", &MasteringEngineWrapper::SetLimiterThreshold),
                                          InstanceMethod("getMetrics", &MasteringEngineWrapper::GetMetrics),
                                          InstanceMethod("reset", &MasteringEngineWrapper::Reset),
                                          InstanceMethod("processRealtime", &MasteringEngineWrapper::ProcessRealtime),
                                          InstanceMethod("processRealtimeStereo", &MasteringEngineWrapper::ProcessRealtimeStereo),
                                          InstanceMethod("prepareForRealtime", &MasteringEngineWrapper::PrepareForRealtime),
                                          InstanceMethod("setMasterGainDb", &MasteringEngineWrapper::SetMasterGainDb),
                                          InstanceMethod("rampMasterGainDb", &MasteringEngineWrapper::RampMasterGainDb),
                                          InstanceMethod("scheduleMasterGainRamp", &MasteringEngineWrapper::ScheduleMasterGainRamp),
                                          InstanceMethod("scheduleParameterRamp", &MasteringEngineWrapper::ScheduleParameterRamp),
                                          InstanceMethod("scheduleParameterStep", &MasteringEngineWrapper::ScheduleParameterStep),
                                          InstanceMethod("getParameterValue", &MasteringEngineWrapper::GetParameterValue),
                                          InstanceMethod("isParameterAutomated", &MasteringEngineWrapper::IsParameterAutomated),
                                          InstanceMethod("getDroppedAutomationEventCount", &MasteringEngineWrapper::GetDroppedAutomationEventCount),
                                          InstanceMethod("getSampleClock", &MasteringEngineWrapper::GetSampleClock),
                                          InstanceMethod("setSampleClock", &MasteringEngineWrapper::SetSampleClock),
                                          InstanceMethod("getLatencySamples", &MasteringEngineWrapper::GetLatencySamples),
                                          InstanceMethod("isGainRampActive", &MasteringEngineWrapper::IsGainRampActive),
                                          InstanceMethod("getMasterGainDb", &MasteringEngineWrapper::GetMasterGainDb),
                                          InstanceMethod("solveProgrammeGainDb", &MasteringEngineWrapper::SolveProgrammeGainDb),
                                      });

    Napi::FunctionReference* constructor = new Napi::FunctionReference();
    *constructor = Napi::Persistent(func);
    env.SetInstanceData(constructor);

    exports.Set("MasteringEngine", func);
    return exports;
  }

  MasteringEngineWrapper(const Napi::CallbackInfo& info) : Napi::ObjectWrap<MasteringEngineWrapper>(info) {
    Napi::Env env = info.Env();

    float sample_rate = 48000.0f;
    if (info.Length() > 0 && info[0].IsNumber()) {
      sample_rate = info[0].As<Napi::Number>().FloatValue();
    }

    engine_ = std::make_unique<EchoSoundLab::MasteringEngine>(sample_rate);
  }

private:
  std::unique_ptr<EchoSoundLab::MasteringEngine> engine_;

  Napi::Value Process(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }

    Napi::Float32Array input_array = info[0].As<Napi::Float32Array>();
    float* input_data = input_array.Data();
    size_t num_samples = input_array.ElementLength();

    int num_channels = 1;
    if (info.Length() > 1 && info[1].IsNumber()) {
      num_channels = info[1].As<Napi::Number>().Int32Value();
    }

    // Process
    std::vector<float> output = engine_->ProcessBlock(input_data, num_samples, num_channels);

    // Return as Float32Array
    Napi::Float32Array result = Napi::Float32Array::New(env, output.size());
    std::memcpy(result.Data(), output.data(), output.size() * sizeof(float));

    return result;
  }

  // processStereo(Float32Array left, Float32Array right) -> [left, right]
  Napi::Value ProcessStereo(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 2 || !info[0].IsTypedArray() || !info[1].IsTypedArray()) {
      Napi::TypeError::New(env, "Two Float32Arrays expected (left, right)")
          .ThrowAsJavaScriptException();
      return env.Null();
    }

    Napi::Float32Array left = info[0].As<Napi::Float32Array>();
    Napi::Float32Array right = info[1].As<Napi::Float32Array>();

    if (left.ElementLength() != right.ElementLength()) {
      Napi::TypeError::New(env, "left and right must be the same length")
          .ThrowAsJavaScriptException();
      return env.Null();
    }

    const size_t num_samples = left.ElementLength();
    auto result = engine_->ProcessStereoBlock(left.Data(), right.Data(), num_samples);

    Napi::Float32Array out_l = Napi::Float32Array::New(env, result.first.size());
    Napi::Float32Array out_r = Napi::Float32Array::New(env, result.second.size());
    std::memcpy(out_l.Data(), result.first.data(), result.first.size() * sizeof(float));
    std::memcpy(out_r.Data(), result.second.data(), result.second.size() * sizeof(float));

    Napi::Array pair = Napi::Array::New(env, 2);
    pair.Set(uint32_t(0), out_l);
    pair.Set(uint32_t(1), out_r);
    return pair;
  }

  Napi::Value SetLUFSTarget(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "Number expected").ThrowAsJavaScriptException();
      return env.Null();
    }

    float lufs = info[0].As<Napi::Number>().FloatValue();
    engine_->SetLUFSTarget(lufs);

    return env.Undefined();
  }

  Napi::Value SetSaturation(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
      Napi::TypeError::New(env, "Two Numbers expected").ThrowAsJavaScriptException();
      return env.Null();
    }

    float amount = info[0].As<Napi::Number>().FloatValue();
    float drive = info[1].As<Napi::Number>().FloatValue();
    engine_->SetSaturation(amount, drive);

    return env.Undefined();
  }

  Napi::Value SetLimiterThreshold(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "Number expected").ThrowAsJavaScriptException();
      return env.Null();
    }

    engine_->SetLimiterThreshold(info[0].As<Napi::Number>().FloatValue());
    return env.Undefined();
  }

  Napi::Value GetMetrics(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    auto metrics = engine_->GetMetrics();

    Napi::Object result = Napi::Object::New(env);
    result.Set("momentary_lufs", Napi::Number::New(env, metrics.momentary_lufs));
    result.Set("short_term_lufs", Napi::Number::New(env, metrics.short_term_lufs));
    result.Set("integrated_lufs", Napi::Number::New(env, metrics.integrated_lufs));
    result.Set("loudness_range", Napi::Number::New(env, metrics.loudness_range));
    result.Set("true_peak", Napi::Number::New(env, metrics.true_peak));
    result.Set("true_peak_dbfs", Napi::Number::New(env, metrics.true_peak_dbfs));

    // Count of non-finite input samples replaced with silence. Non-zero means
    // the signal reaching the engine was already corrupt; surfaced here so the
    // condition is diagnosable rather than silently absorbed.
    result.Set("non_finite_input_count",
               Napi::Number::New(env, static_cast<double>(engine_->GetNonFiniteInputCount())));

    // Non-zero means the loudness target was solved from a buffer too short to
    // measure (< 400 ms). The render is not the one a whole-programme call
    // produces. See the ProcessBlock docs.
    result.Set("short_block_call_count",
               Napi::Number::New(env, static_cast<double>(engine_->GetShortBlockCallCount())));

    return result;
  }

  Napi::Value ProcessRealtime(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array input_array = info[0].As<Napi::Float32Array>();
    int num_channels = 1;
    if (info.Length() > 1 && info[1].IsNumber()) {
      num_channels = info[1].As<Napi::Number>().Int32Value();
    }

    std::vector<float> output = engine_->ProcessRealtimeBlock(
        input_array.Data(), input_array.ElementLength(), num_channels);

    Napi::Float32Array result = Napi::Float32Array::New(env, output.size());
    std::memcpy(result.Data(), output.data(), output.size() * sizeof(float));
    return result;
  }

  Napi::Value ProcessRealtimeStereo(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsTypedArray() || !info[1].IsTypedArray()) {
      Napi::TypeError::New(env, "two Float32Arrays expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array left = info[0].As<Napi::Float32Array>();
    Napi::Float32Array right = info[1].As<Napi::Float32Array>();
    if (left.ElementLength() != right.ElementLength()) {
      Napi::TypeError::New(env, "left and right must be the same length")
          .ThrowAsJavaScriptException();
      return env.Null();
    }

    auto result = engine_->ProcessRealtimeStereoBlock(
        left.Data(), right.Data(), left.ElementLength());

    Napi::Float32Array out_l = Napi::Float32Array::New(env, result.first.size());
    Napi::Float32Array out_r = Napi::Float32Array::New(env, result.second.size());
    std::memcpy(out_l.Data(), result.first.data(), result.first.size() * sizeof(float));
    std::memcpy(out_r.Data(), result.second.data(), result.second.size() * sizeof(float));

    Napi::Array pair = Napi::Array::New(env, 2);
    pair.Set(uint32_t(0), out_l);
    pair.Set(uint32_t(1), out_r);
    return pair;
  }

  Napi::Value PrepareForRealtime(const Napi::CallbackInfo& info) {
    engine_->PrepareForRealtime();
    return info.Env().Undefined();
  }

  Napi::Value SetMasterGainDb(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "number expected").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    engine_->SetMasterGainDb(info[0].As<Napi::Number>().FloatValue());
    return env.Undefined();
  }

  Napi::Value RampMasterGainDb(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
      Napi::TypeError::New(env, "expected (targetDb, durationMs)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    engine_->RampMasterGainDb(info[0].As<Napi::Number>().FloatValue(),
                              info[1].As<Napi::Number>().FloatValue());
    return env.Undefined();
  }

  Napi::Value ScheduleMasterGainRamp(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsNumber() || !info[1].IsNumber() || !info[2].IsNumber()) {
      Napi::TypeError::New(env, "expected (targetDb, startSample, durationSamples)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const double start = info[1].As<Napi::Number>().DoubleValue();
    const double dur = info[2].As<Napi::Number>().DoubleValue();
    if (start < 0 || dur < 0) {
      Napi::RangeError::New(env, "startSample and durationSamples must not be negative")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    engine_->ScheduleMasterGainRamp(info[0].As<Napi::Number>().FloatValue(),
                                    static_cast<uint64_t>(start),
                                    static_cast<uint64_t>(dur));
    return env.Undefined();
  }

  /** Validate and convert a parameter id coming from JS. */
  static bool ReadParam(const Napi::CallbackInfo& info, int index, EchoSoundLab::AutomatableParam& out) {
    if (!info[index].IsNumber()) return false;
    const int raw = info[index].As<Napi::Number>().Int32Value();
    if (raw < 0 || raw >= static_cast<int>(EchoSoundLab::AutomatableParam::Count)) return false;
    out = static_cast<EchoSoundLab::AutomatableParam>(raw);
    return true;
  }

  Napi::Value ScheduleParameterRamp(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    EchoSoundLab::AutomatableParam param;
    if (info.Length() < 4 || !ReadParam(info, 0, param) || !info[1].IsNumber() ||
        !info[2].IsNumber() || !info[3].IsNumber()) {
      Napi::TypeError::New(env, "expected (param, target, startSample, durationSamples)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const double start = info[2].As<Napi::Number>().DoubleValue();
    const double dur = info[3].As<Napi::Number>().DoubleValue();
    if (start < 0 || dur < 0) {
      Napi::RangeError::New(env, "startSample and durationSamples must not be negative")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const bool ok = engine_->ScheduleParameterRamp(
        param, info[1].As<Napi::Number>().FloatValue(),
        static_cast<uint64_t>(start), static_cast<uint64_t>(dur));
    return Napi::Boolean::New(env, ok);
  }

  Napi::Value ScheduleParameterStep(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    EchoSoundLab::AutomatableParam param;
    if (info.Length() < 3 || !ReadParam(info, 0, param) || !info[1].IsNumber() ||
        !info[2].IsNumber()) {
      Napi::TypeError::New(env, "expected (param, target, atSample)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const double at = info[2].As<Napi::Number>().DoubleValue();
    if (at < 0) {
      Napi::RangeError::New(env, "atSample must not be negative")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const bool ok = engine_->ScheduleParameterStep(
        param, info[1].As<Napi::Number>().FloatValue(), static_cast<uint64_t>(at));
    return Napi::Boolean::New(env, ok);
  }

  Napi::Value GetParameterValue(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    EchoSoundLab::AutomatableParam param;
    if (info.Length() < 1 || !ReadParam(info, 0, param)) {
      Napi::TypeError::New(env, "unknown parameter id").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    return Napi::Number::New(env, engine_->GetParameterValue(param));
  }

  Napi::Value IsParameterAutomated(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    EchoSoundLab::AutomatableParam param;
    if (info.Length() < 1 || !ReadParam(info, 0, param)) {
      Napi::TypeError::New(env, "unknown parameter id").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    return Napi::Boolean::New(env, engine_->IsParameterAutomated(param));
  }

  Napi::Value GetDroppedAutomationEventCount(const Napi::CallbackInfo& info) {
    return Napi::Number::New(
        info.Env(), static_cast<double>(engine_->GetDroppedAutomationEventCount()));
  }

  Napi::Value GetLatencySamples(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(),
                             static_cast<double>(engine_->GetLatencySamples()));
  }

  // Named to match the graph's setSampleClock rather than the C++ SeekTo, so a
  // transport can drive either clock through one interface without knowing
  // which of the two it is holding.
  Napi::Value SetSampleClock(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "setSampleClock(position) requires a number").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const double pos = info[0].As<Napi::Number>().DoubleValue();
    if (!(pos >= 0.0)) {
      Napi::RangeError::New(env, "setSampleClock: position must be >= 0").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    engine_->SeekTo(static_cast<uint64_t>(pos));
    return env.Undefined();
  }

  Napi::Value GetSampleClock(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(),
                             static_cast<double>(engine_->GetSampleClock()));
  }

  Napi::Value IsGainRampActive(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), engine_->IsGainRampActive());
  }

  Napi::Value GetMasterGainDb(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), engine_->GetMasterGainDb());
  }

  Napi::Value SolveProgrammeGainDb(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array input_array = info[0].As<Napi::Float32Array>();
    int num_channels = 1;
    if (info.Length() > 1 && info[1].IsNumber()) {
      num_channels = info[1].As<Napi::Number>().Int32Value();
    }
    return Napi::Number::New(env, engine_->SolveProgrammeGainDb(
        input_array.Data(), input_array.ElementLength(), num_channels));
  }

  Napi::Value Reset(const Napi::CallbackInfo& info) {
    engine_->Reset();
    return info.Env().Undefined();
  }
};

// Defined in src/audio-io/recorder.cpp, src/vocal-binding.cpp and
// src/eq-binding.cpp
Napi::Object InitRecorder(Napi::Env env, Napi::Object exports);
Napi::Object InitVocalChain(Napi::Env env, Napi::Object exports);
Napi::Object InitParametricEQ(Napi::Env env, Napi::Object exports);
Napi::Object InitTruePeakLimiter(Napi::Env env, Napi::Object exports);
Napi::Object InitAudioGraph(Napi::Env env, Napi::Object exports);
Napi::Object InitAudioUnitPlugin(Napi::Env env, Napi::Object exports);
Napi::Object InitTransport(Napi::Env env, Napi::Object exports);

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  MasteringEngineWrapper::Init(env, exports);
  InitRecorder(env, exports);
  InitVocalChain(env, exports);
  InitParametricEQ(env, exports);
  InitTruePeakLimiter(env, exports);
  InitAudioGraph(env, exports);
  InitAudioUnitPlugin(env, exports);
  InitTransport(env, exports);
  return exports;
}

NODE_API_MODULE(echo_sound_lab, Init);
