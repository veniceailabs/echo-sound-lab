#include <napi.h>

#include <memory>
#include <string>
#include <vector>

#include "echo/plugin/au-host.h"

// Exposes the Audio Unit host to JavaScript.
//
// Discovery is a static call because it does not need an instance and must not
// load anything: enumerating a machine's plugins is metadata only.

class AudioUnitPluginWrapper : public Napi::ObjectWrap<AudioUnitPluginWrapper> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "AudioUnitPlugin",
        {
            StaticMethod("discover", &AudioUnitPluginWrapper::Discover),
            InstanceMethod("load", &AudioUnitPluginWrapper::Load),
            InstanceMethod("unload", &AudioUnitPluginWrapper::Unload),
            InstanceMethod("isLoaded", &AudioUnitPluginWrapper::IsLoaded),
            InstanceMethod("process", &AudioUnitPluginWrapper::Process),
            InstanceMethod("getLatencySamples", &AudioUnitPluginWrapper::GetLatency),
            InstanceMethod("getTailSamples", &AudioUnitPluginWrapper::GetTail),
            InstanceMethod("getParameters", &AudioUnitPluginWrapper::GetParameters),
            InstanceMethod("setParameter", &AudioUnitPluginWrapper::SetParameter),
            InstanceMethod("getParameter", &AudioUnitPluginWrapper::GetParameter),
            InstanceMethod("setBypassed", &AudioUnitPluginWrapper::SetBypassed),
            InstanceMethod("isBypassed", &AudioUnitPluginWrapper::IsBypassed),
            InstanceMethod("saveState", &AudioUnitPluginWrapper::SaveState),
            InstanceMethod("restoreState", &AudioUnitPluginWrapper::RestoreState),
            InstanceMethod("lastError", &AudioUnitPluginWrapper::LastError),
            InstanceMethod("info", &AudioUnitPluginWrapper::Info),
        });
    exports.Set("AudioUnitPlugin", func);
    return exports;
  }

  AudioUnitPluginWrapper(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<AudioUnitPluginWrapper>(info),
        host_(std::make_unique<EchoSoundLab::Plugin::AudioUnitHost>()) {}

private:
  std::unique_ptr<EchoSoundLab::Plugin::AudioUnitHost> host_;

  static uint32_t FourCC(const std::string& s) {
    if (s.size() != 4) return 0;
    return (uint32_t(uint8_t(s[0])) << 24) | (uint32_t(uint8_t(s[1])) << 16) |
           (uint32_t(uint8_t(s[2])) << 8) | uint32_t(uint8_t(s[3]));
  }

  static Napi::Value Discover(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    uint32_t type = 0;
    if (info.Length() > 0 && info[0].IsString()) {
      type = FourCC(info[0].As<Napi::String>().Utf8Value());
    }
    const auto found = EchoSoundLab::Plugin::AudioUnitHost::Discover(type);
    Napi::Array arr = Napi::Array::New(env, found.size());
    for (size_t i = 0; i < found.size(); ++i) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("name", Napi::String::New(env, found[i].name));
      o.Set("manufacturer", Napi::String::New(env, found[i].manufacturer));
      o.Set("identifier", Napi::String::New(env, found[i].identifier));
      o.Set("version", Napi::Number::New(env, found[i].version));
      o.Set("sandboxSafe", Napi::Boolean::New(env, found[i].sandboxSafe));
      arr.Set(uint32_t(i), o);
    }
    return arr;
  }

  Napi::Value Load(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsString()) {
      Napi::TypeError::New(env, "load(identifier, [sampleRate], [blockSize], [channels])")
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
    size_t ch = 2;
    if (info.Length() > 3 && info[3].IsNumber()) {
      const int64_t c = info[3].As<Napi::Number>().Int64Value();
      if (c > 0) ch = size_t(c);
    }
    return Napi::Boolean::New(env, host_->Load(id, sr, block, ch));
  }

  Napi::Value Unload(const Napi::CallbackInfo& info) {
    host_->Unload();
    return info.Env().Undefined();
  }
  Napi::Value IsLoaded(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), host_->IsLoaded());
  }

  /** process([Float32Array, ...]) -> [Float32Array, ...] or null on failure. */
  Napi::Value Process(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsArray()) {
      Napi::TypeError::New(env, "process([channel, ...])").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Array in = info[0].As<Napi::Array>();
    const size_t ch = in.Length();
    if (ch == 0) return env.Null();

    std::vector<Napi::Float32Array> out;
    std::vector<float*> ptrs;
    size_t frames = 0;
    for (size_t c = 0; c < ch; ++c) {
      Napi::Float32Array src = in.Get(uint32_t(c)).As<Napi::Float32Array>();
      if (c == 0) frames = src.ElementLength();
      Napi::Float32Array copy = Napi::Float32Array::New(env, frames);
      std::memcpy(copy.Data(), src.Data(), frames * sizeof(float));
      out.push_back(copy);
      ptrs.push_back(copy.Data());
    }

    if (!host_->Process(ptrs.data(), ch, frames)) return env.Null();

    Napi::Array result = Napi::Array::New(env, ch);
    for (size_t c = 0; c < ch; ++c) result.Set(uint32_t(c), out[c]);
    return result;
  }

  Napi::Value GetLatency(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), double(host_->GetLatencySamples()));
  }
  Napi::Value GetTail(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), double(host_->GetTailSamples()));
  }

  Napi::Value GetParameters(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    const auto params = host_->GetParameters();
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

  Napi::Value SetParameter(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(),
        host_->SetParameter(uint32_t(info[0].As<Napi::Number>().Int64Value()),
                            info[1].As<Napi::Number>().FloatValue()));
  }
  Napi::Value GetParameter(const Napi::CallbackInfo& info) {
    float v = 0;
    if (!host_->GetParameter(uint32_t(info[0].As<Napi::Number>().Int64Value()), v)) {
      return info.Env().Null();
    }
    return Napi::Number::New(info.Env(), v);
  }
  Napi::Value SetBypassed(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), host_->SetBypassed(info[0].As<Napi::Boolean>().Value()));
  }
  Napi::Value IsBypassed(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), host_->IsBypassed());
  }

  Napi::Value SaveState(const Napi::CallbackInfo& info) {
    std::string blob;
    if (!host_->SaveState(blob)) return info.Env().Null();
    return Napi::Buffer<char>::Copy(info.Env(), blob.data(), blob.size());
  }
  Napi::Value RestoreState(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsBuffer()) return Napi::Boolean::New(env, false);
    auto buf = info[0].As<Napi::Buffer<char>>();
    return Napi::Boolean::New(env, host_->RestoreState(std::string(buf.Data(), buf.Length())));
  }

  Napi::Value LastError(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), host_->LastError());
  }
  Napi::Value Info(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    Napi::Object o = Napi::Object::New(env);
    o.Set("name", Napi::String::New(env, host_->Info().name));
    o.Set("identifier", Napi::String::New(env, host_->Info().identifier));
    return o;
  }
};

Napi::Object InitAudioUnitPlugin(Napi::Env env, Napi::Object exports) {
  return AudioUnitPluginWrapper::Init(env, exports);
}
