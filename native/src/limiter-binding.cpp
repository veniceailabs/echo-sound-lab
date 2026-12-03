#include <napi.h>

#include <cstring>
#include <memory>
#include <vector>

#include "echo/dsp/limiter.h"

// Exposes TruePeakLimiter to JavaScript so the limiter can be tested directly
// rather than only through the whole mastering chain. A limiter defect
// measured at the end of a chain is hard to attribute; measured at the
// limiter's own terminals it is unambiguous.

class TruePeakLimiterWrapper : public Napi::ObjectWrap<TruePeakLimiterWrapper> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "TruePeakLimiter",
        {
            InstanceMethod("process", &TruePeakLimiterWrapper::Process),
            InstanceMethod("processStereo", &TruePeakLimiterWrapper::ProcessStereo),
            InstanceMethod("setParameters", &TruePeakLimiterWrapper::SetParameters),
            InstanceMethod("getLatencySamples", &TruePeakLimiterWrapper::GetLatencySamples),
            InstanceMethod("getGainReduction", &TruePeakLimiterWrapper::GetGainReduction),
            InstanceMethod("detectTruePeak", &TruePeakLimiterWrapper::DetectTruePeak),
            InstanceMethod("reset", &TruePeakLimiterWrapper::Reset),
        });
    exports.Set("TruePeakLimiter", func);
    return exports;
  }

  TruePeakLimiterWrapper(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<TruePeakLimiterWrapper>(info) {
    float sample_rate = 48000.0f;
    float lookahead_ms = 5.0f;
    if (info.Length() > 0 && info[0].IsNumber()) {
      sample_rate = info[0].As<Napi::Number>().FloatValue();
    }
    if (info.Length() > 1 && info[1].IsNumber()) {
      lookahead_ms = info[1].As<Napi::Number>().FloatValue();
    }
    if (!(sample_rate > 0.0f)) {
      Napi::RangeError::New(info.Env(), "sample rate must be positive")
          .ThrowAsJavaScriptException();
      return;
    }
    limiter_ = std::make_unique<EchoSoundLab::DSP::TruePeakLimiter>(sample_rate, lookahead_ms);
  }

private:
  std::unique_ptr<EchoSoundLab::DSP::TruePeakLimiter> limiter_;

  Napi::Value Process(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array in = info[0].As<Napi::Float32Array>();
    const size_t n = in.ElementLength();

    // Optional block size, so a caller can prove the result does not depend on
    // how the stream was chopped up.
    size_t block = n;
    if (info.Length() > 1 && info[1].IsNumber()) {
      const int64_t requested = info[1].As<Napi::Number>().Int64Value();
      if (requested > 0) block = static_cast<size_t>(requested);
    }

    Napi::Float32Array out = Napi::Float32Array::New(env, n);
    std::memcpy(out.Data(), in.Data(), n * sizeof(float));
    for (size_t off = 0; off < n; off += block) {
      const size_t count = std::min(block, n - off);
      limiter_->ProcessBlock(out.Data() + off, count);
    }
    return out;
  }

  Napi::Value ProcessStereo(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsTypedArray() || !info[1].IsTypedArray()) {
      Napi::TypeError::New(env, "two Float32Arrays expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array l = info[0].As<Napi::Float32Array>();
    Napi::Float32Array r = info[1].As<Napi::Float32Array>();
    const size_t n = std::min(l.ElementLength(), r.ElementLength());

    size_t block = n;
    if (info.Length() > 2 && info[2].IsNumber()) {
      const int64_t requested = info[2].As<Napi::Number>().Int64Value();
      if (requested > 0) block = static_cast<size_t>(requested);
    }

    Napi::Float32Array out_l = Napi::Float32Array::New(env, n);
    Napi::Float32Array out_r = Napi::Float32Array::New(env, n);
    std::memcpy(out_l.Data(), l.Data(), n * sizeof(float));
    std::memcpy(out_r.Data(), r.Data(), n * sizeof(float));
    for (size_t off = 0; off < n; off += block) {
      const size_t count = std::min(block, n - off);
      limiter_->ProcessStereo(out_l.Data() + off, out_r.Data() + off, count);
    }

    Napi::Array pair = Napi::Array::New(env, 2);
    pair.Set(uint32_t(0), out_l);
    pair.Set(uint32_t(1), out_r);
    return pair;
  }

  Napi::Value SetParameters(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "setParameters(thresholdDbfs, attackMs, releaseMs)")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const float threshold = info[0].As<Napi::Number>().FloatValue();
    const float attack = info.Length() > 1 && info[1].IsNumber()
        ? info[1].As<Napi::Number>().FloatValue() : 0.5f;
    const float release = info.Length() > 2 && info[2].IsNumber()
        ? info[2].As<Napi::Number>().FloatValue() : 100.0f;
    limiter_->SetParameters(threshold, attack, release);
    return env.Undefined();
  }

  /**
   * The limiter's own idea of the true peak of a buffer, in dBFS.
   *
   * Exposed so a test can compare what the DETECTOR sees against an independent
   * meter, which is what separates "the limiter cannot see inter-sample peaks"
   * from "the limiter sees them and mishandles them".
   */
  Napi::Value DetectTruePeak(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array in = info[0].As<Napi::Float32Array>();
    const float peak = EchoSoundLab::DSP::TruePeakLimiter::MeasureTruePeak(
        in.Data(), in.ElementLength());
    return Napi::Number::New(env, peak > 0.0f ? 20.0f * std::log10(peak) : -200.0);
  }

  Napi::Value GetLatencySamples(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), static_cast<double>(limiter_->GetLatencySamples()));
  }

  Napi::Value GetGainReduction(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), limiter_->GetGainReduction());
  }

  Napi::Value Reset(const Napi::CallbackInfo& info) {
    limiter_->Reset();
    return info.Env().Undefined();
  }
};

Napi::Object InitTruePeakLimiter(Napi::Env env, Napi::Object exports) {
  return TruePeakLimiterWrapper::Init(env, exports);
}
