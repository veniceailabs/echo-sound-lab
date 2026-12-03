#include <napi.h>

#include <cstring>
#include <memory>
#include <string>

#include "echo/dsp/eq.h"

// Exposes the existing ParametricEQ to JavaScript.
//
// The mixing engine needs corrective EQ on the beat and on the vocal
// INDEPENDENTLY, before either reaches the mix bus. Until now the only EQ
// reachable from JS was the one buried inside MasteringEngine, which operates
// on the summed programme — using it for mix decisions would mean applying a
// vocal correction to the whole record. This binding adds no DSP; it makes the
// already-tested DSP addressable per source.

class ParametricEQWrapper : public Napi::ObjectWrap<ParametricEQWrapper> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "ParametricEQ",
        {
            InstanceMethod("process", &ParametricEQWrapper::Process),
            InstanceMethod("setBand", &ParametricEQWrapper::SetBand),
            InstanceMethod("getBand", &ParametricEQWrapper::GetBand),
            InstanceMethod("getResponseAt", &ParametricEQWrapper::GetResponseAt),
            InstanceMethod("getLatencySamples", &ParametricEQWrapper::GetLatencySamples),
            InstanceMethod("reset", &ParametricEQWrapper::Reset),
            StaticValue("NUM_BANDS",
                        Napi::Number::New(env, EchoSoundLab::DSP::ParametricEQ::NUM_BANDS)),
        });

    exports.Set("ParametricEQ", func);
    return exports;
  }

  ParametricEQWrapper(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<ParametricEQWrapper>(info) {
    float sample_rate = 48000.0f;
    if (info.Length() > 0 && info[0].IsNumber()) {
      sample_rate = info[0].As<Napi::Number>().FloatValue();
    }
    if (!(sample_rate > 0.0f)) {
      Napi::RangeError::New(info.Env(), "sample rate must be positive")
          .ThrowAsJavaScriptException();
      return;
    }
    eq_ = std::make_unique<EchoSoundLab::DSP::ParametricEQ>(sample_rate);
    sample_rate_ = sample_rate;
  }

private:
  std::unique_ptr<EchoSoundLab::DSP::ParametricEQ> eq_;
  float sample_rate_ = 48000.0f;

  using FilterType = EchoSoundLab::DSP::ParametricEQ::FilterType;

  static const char* TypeName(FilterType t) {
    switch (t) {
      case FilterType::LOW_SHELF: return "lowShelf";
      case FilterType::HIGH_SHELF: return "highShelf";
      case FilterType::PEAK:
      default: return "peak";
    }
  }

  Napi::Value Process(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsTypedArray()) {
      Napi::TypeError::New(env, "Float32Array expected").ThrowAsJavaScriptException();
      return env.Null();
    }
    Napi::Float32Array in = info[0].As<Napi::Float32Array>();
    const size_t n = in.ElementLength();

    // Copy out, so the caller's source buffer is never mutated. A mix engine
    // reuses its source planes for analysis and for the dry path.
    Napi::Float32Array out = Napi::Float32Array::New(env, n);
    std::memcpy(out.Data(), in.Data(), n * sizeof(float));
    eq_->ProcessBlock(out.Data(), n);
    return out;
  }

  Napi::Value SetBand(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsObject()) {
      Napi::TypeError::New(env, "setBand(index, { frequency, gainDb, q, type })")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const int index = info[0].As<Napi::Number>().Int32Value();
    if (index < 0 || index >= EchoSoundLab::DSP::ParametricEQ::NUM_BANDS) {
      Napi::RangeError::New(env, "band index out of range").ThrowAsJavaScriptException();
      return env.Undefined();
    }

    Napi::Object o = info[1].As<Napi::Object>();
    EchoSoundLab::DSP::ParametricEQ::BandParameters p = eq_->GetBand(index);

    if (o.Has("frequency")) p.frequency = o.Get("frequency").As<Napi::Number>().FloatValue();
    if (o.Has("gainDb")) p.gain = o.Get("gainDb").As<Napi::Number>().FloatValue();
    if (o.Has("q")) p.q_factor = o.Get("q").As<Napi::Number>().FloatValue();
    if (o.Has("type")) {
      const std::string t = o.Get("type").As<Napi::String>().Utf8Value();
      if (t == "peak") p.type = FilterType::PEAK;
      else if (t == "lowShelf") p.type = FilterType::LOW_SHELF;
      else if (t == "highShelf") p.type = FilterType::HIGH_SHELF;
      else {
        Napi::TypeError::New(env, "type must be peak, lowShelf or highShelf")
            .ThrowAsJavaScriptException();
        return env.Undefined();
      }
    }

    // Reject values the biquad design cannot honour, rather than silently
    // producing an unstable filter. Nyquist is the hard bound on frequency; the
    // gain and Q bounds are the documented operating range of BandParameters.
    if (!(p.frequency > 0.0f) || p.frequency >= sample_rate_ * 0.5f) {
      Napi::RangeError::New(env, "frequency must be above 0 and below Nyquist")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    if (!(p.q_factor > 0.0f)) {
      Napi::RangeError::New(env, "q must be positive").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    if (!std::isfinite(p.gain)) {
      Napi::RangeError::New(env, "gainDb must be finite").ThrowAsJavaScriptException();
      return env.Undefined();
    }

    eq_->SetBand(index, p);
    return env.Undefined();
  }

  Napi::Value GetBand(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "getBand(index)").ThrowAsJavaScriptException();
      return env.Null();
    }
    const int index = info[0].As<Napi::Number>().Int32Value();
    if (index < 0 || index >= EchoSoundLab::DSP::ParametricEQ::NUM_BANDS) {
      Napi::RangeError::New(env, "band index out of range").ThrowAsJavaScriptException();
      return env.Null();
    }
    const auto p = eq_->GetBand(index);
    Napi::Object result = Napi::Object::New(env);
    result.Set("frequency", Napi::Number::New(env, p.frequency));
    result.Set("gainDb", Napi::Number::New(env, p.gain));
    result.Set("q", Napi::Number::New(env, p.q_factor));
    result.Set("type", Napi::String::New(env, TypeName(p.type)));
    return result;
  }

  Napi::Value GetResponseAt(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(env, "getResponseAt(hz)").ThrowAsJavaScriptException();
      return env.Null();
    }
    const float hz = info[0].As<Napi::Number>().FloatValue();
    return Napi::Number::New(env, eq_->GetResponseAt(hz));
  }

  Napi::Value GetLatencySamples(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(),
                             static_cast<double>(eq_->GetLatencySamples()));
  }

  Napi::Value Reset(const Napi::CallbackInfo& info) {
    eq_->Reset();
    return info.Env().Undefined();
  }
};

Napi::Object InitParametricEQ(Napi::Env env, Napi::Object exports) {
  return ParametricEQWrapper::Init(env, exports);
}
