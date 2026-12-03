#include "echo/plugin/au-host.h"

#include <algorithm>
#include <cstring>

#if defined(__APPLE__)
#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>
#endif

namespace EchoSoundLab::Plugin {

#if defined(__APPLE__)

namespace {

std::string FourCC(uint32_t code) {
  char s[5] = {
      static_cast<char>((code >> 24) & 0xFF), static_cast<char>((code >> 16) & 0xFF),
      static_cast<char>((code >> 8) & 0xFF), static_cast<char>(code & 0xFF), 0};
  return std::string(s);
}

uint32_t FromFourCC(const std::string& s) {
  if (s.size() != 4) return 0;
  return (static_cast<uint32_t>(static_cast<unsigned char>(s[0])) << 24) |
         (static_cast<uint32_t>(static_cast<unsigned char>(s[1])) << 16) |
         (static_cast<uint32_t>(static_cast<unsigned char>(s[2])) << 8) |
         static_cast<uint32_t>(static_cast<unsigned char>(s[3]));
}

std::string CFToString(CFStringRef s) {
  if (!s) return {};
  const CFIndex len = CFStringGetLength(s);
  const CFIndex max = CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8) + 1;
  std::string out(static_cast<size_t>(max), '\0');
  if (CFStringGetCString(s, out.data(), max, kCFStringEncodingUTF8)) {
    out.resize(std::strlen(out.c_str()));
    return out;
  }
  return {};
}

}  // namespace

/**
 * The render callback that feeds the plugin its input.
 *
 * An effect Audio Unit pulls: calling AudioUnitRender makes the unit ask for
 * input through this callback. The host therefore hands it a pointer to the
 * caller's own planar buffers rather than copying, so a block round-trips with
 * one copy out rather than two.
 */
struct AudioUnitHost::Impl {
  std::vector<AudioBufferList*> unused;
  const float* const* input = nullptr;
  size_t input_channels = 0;
  size_t input_frames = 0;
  std::vector<std::vector<float>> scratch;   // owns the render output
  std::vector<uint8_t> buffer_list_storage;  // AudioBufferList + trailing buffers

  static OSStatus InputCallback(void* refcon, AudioUnitRenderActionFlags*,
                                const AudioTimeStamp*, UInt32, UInt32 frames,
                                AudioBufferList* io) {
    auto* self = static_cast<Impl*>(refcon);
    for (UInt32 c = 0; c < io->mNumberBuffers; ++c) {
      auto* dst = static_cast<float*>(io->mBuffers[c].mData);
      if (!dst) continue;
      const size_t n = std::min<size_t>(frames, self->input_frames);
      if (self->input && c < self->input_channels) {
        std::memcpy(dst, self->input[c], n * sizeof(float));
        if (n < frames) std::memset(dst + n, 0, (frames - n) * sizeof(float));
      } else {
        std::memset(dst, 0, frames * sizeof(float));
      }
    }
    return noErr;
  }
};

AudioUnitHost::AudioUnitHost() : impl_(std::make_unique<Impl>()) {}
AudioUnitHost::~AudioUnitHost() { Unload(); }

std::vector<AudioUnitInfo> AudioUnitHost::Discover(uint32_t type) {
  std::vector<AudioUnitInfo> out;

  AudioComponentDescription search{};
  search.componentType = type;
  search.componentSubType = 0;
  search.componentManufacturer = 0;

  AudioComponent comp = nullptr;
  while ((comp = AudioComponentFindNext(comp, &search)) != nullptr) {
    AudioComponentDescription desc{};
    if (AudioComponentGetDescription(comp, &desc) != noErr) continue;

    AudioUnitInfo info;
    info.type = desc.componentType;
    info.subtype = desc.componentSubType;
    info.manufacturerId = desc.componentManufacturer;
    info.identifier = FourCC(desc.componentType) + ":" + FourCC(desc.componentSubType) +
                      ":" + FourCC(desc.componentManufacturer);

    CFStringRef name = nullptr;
    if (AudioComponentCopyName(comp, &name) == noErr && name) {
      info.name = CFToString(name);
      CFRelease(name);
    }
    // Components report "Manufacturer: Product"; split so a caller can group.
    const auto colon = info.name.find(':');
    if (colon != std::string::npos) {
      info.manufacturer = info.name.substr(0, colon);
    }

    UInt32 version = 0;
    if (AudioComponentGetVersion(comp, &version) == noErr) info.version = version;

    // Sandbox safety is metadata, and worth surfacing: a plugin that declares
    // itself unsafe is a candidate for out-of-process scanning.
    info.sandboxSafe = (desc.componentFlags & kAudioComponentFlag_SandboxSafe) != 0;

    out.push_back(std::move(info));
  }
  return out;
}

bool AudioUnitHost::ParseIdentifier(const std::string& identifier, uint32_t& type,
                                    uint32_t& subtype, uint32_t& manufacturer) {
  const auto a = identifier.find(':');
  if (a == std::string::npos) return false;
  const auto b = identifier.find(':', a + 1);
  if (b == std::string::npos) return false;
  type = FromFourCC(identifier.substr(0, a));
  subtype = FromFourCC(identifier.substr(a + 1, b - a - 1));
  manufacturer = FromFourCC(identifier.substr(b + 1));
  return type != 0;
}

bool AudioUnitHost::Load(const std::string& identifier, double sample_rate,
                         size_t max_block_size, size_t channels) {
  Unload();
  last_error_.clear();

  uint32_t type = 0, subtype = 0, manufacturer = 0;
  if (!ParseIdentifier(identifier, type, subtype, manufacturer)) {
    last_error_ = "malformed identifier: " + identifier;
    return false;
  }

  AudioComponentDescription desc{};
  desc.componentType = type;
  desc.componentSubType = subtype;
  desc.componentManufacturer = manufacturer;

  AudioComponent comp = AudioComponentFindNext(nullptr, &desc);
  if (!comp) {
    last_error_ = "no installed component matches " + identifier;
    return false;
  }

  AudioComponentDescription actual{};
  AudioComponentGetDescription(comp, &actual);
  info_.type = actual.componentType;
  info_.subtype = actual.componentSubType;
  info_.manufacturerId = actual.componentManufacturer;
  info_.identifier = identifier;
  CFStringRef name = nullptr;
  if (AudioComponentCopyName(comp, &name) == noErr && name) {
    info_.name = CFToString(name);
    CFRelease(name);
  }

  AudioComponentInstance instance = nullptr;
  OSStatus err = AudioComponentInstanceNew(comp, &instance);
  if (err != noErr || !instance) {
    last_error_ = "instantiation failed (OSStatus " + std::to_string(err) + ")";
    return false;
  }
  unit_ = instance;

  sample_rate_ = sample_rate;
  max_block_ = max_block_size;
  channels_ = channels;

  // Non-interleaved float is what the engine already speaks, so it is what the
  // plugin is asked for. A plugin that refuses is reported rather than coerced.
  AudioStreamBasicDescription fmt{};
  fmt.mSampleRate = sample_rate;
  fmt.mFormatID = kAudioFormatLinearPCM;
  fmt.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked |
                     kAudioFormatFlagIsNonInterleaved;
  fmt.mBitsPerChannel = 32;
  fmt.mChannelsPerFrame = static_cast<UInt32>(channels);
  fmt.mFramesPerPacket = 1;
  fmt.mBytesPerFrame = sizeof(float);
  fmt.mBytesPerPacket = sizeof(float);

  err = AudioUnitSetProperty(instance, kAudioUnitProperty_StreamFormat,
                             kAudioUnitScope_Input, 0, &fmt, sizeof(fmt));
  if (err != noErr) {
    last_error_ = "plugin refused the input format (OSStatus " + std::to_string(err) + ")";
    Unload();
    return false;
  }
  err = AudioUnitSetProperty(instance, kAudioUnitProperty_StreamFormat,
                             kAudioUnitScope_Output, 0, &fmt, sizeof(fmt));
  if (err != noErr) {
    last_error_ = "plugin refused the output format (OSStatus " + std::to_string(err) + ")";
    Unload();
    return false;
  }

  UInt32 frames = static_cast<UInt32>(max_block_size);
  err = AudioUnitSetProperty(instance, kAudioUnitProperty_MaximumFramesPerSlice,
                             kAudioUnitScope_Global, 0, &frames, sizeof(frames));
  if (err != noErr) {
    last_error_ = "plugin refused the block size (OSStatus " + std::to_string(err) + ")";
    Unload();
    return false;
  }

  AURenderCallbackStruct cb{};
  cb.inputProc = &Impl::InputCallback;
  cb.inputProcRefCon = impl_.get();
  err = AudioUnitSetProperty(instance, kAudioUnitProperty_SetRenderCallback,
                             kAudioUnitScope_Input, 0, &cb, sizeof(cb));
  if (err != noErr) {
    last_error_ = "could not attach the input callback (OSStatus " + std::to_string(err) + ")";
    Unload();
    return false;
  }

  err = AudioUnitInitialize(instance);
  if (err != noErr) {
    // This is where an unauthorised plugin usually fails.
    last_error_ = "initialisation failed (OSStatus " + std::to_string(err) +
                  "); the plugin may be unlicensed or incompatible";
    Unload();
    return false;
  }

  impl_->scratch.assign(channels, std::vector<float>(max_block_size, 0.0f));
  const size_t list_bytes = sizeof(AudioBufferList) + sizeof(AudioBuffer) * (channels > 0 ? channels - 1 : 0);
  impl_->buffer_list_storage.assign(list_bytes, 0);
  return true;
}

void AudioUnitHost::Unload() {
  if (unit_) {
    auto instance = static_cast<AudioComponentInstance>(unit_);
    AudioUnitUninitialize(instance);
    AudioComponentInstanceDispose(instance);
    unit_ = nullptr;
  }
  bypassed_ = false;
}

bool AudioUnitHost::Process(float* const* channels, size_t num_channels, size_t num_samples) {
  if (!unit_ || num_samples == 0) return false;
  if (num_samples > max_block_) {
    last_error_ = "block larger than the plugin was prepared for";
    return false;
  }

  auto instance = static_cast<AudioComponentInstance>(unit_);
  const size_t ch = std::min(num_channels, channels_);

  impl_->input = channels;
  impl_->input_channels = ch;
  impl_->input_frames = num_samples;

  auto* list = reinterpret_cast<AudioBufferList*>(impl_->buffer_list_storage.data());
  list->mNumberBuffers = static_cast<UInt32>(channels_);
  for (size_t c = 0; c < channels_; ++c) {
    list->mBuffers[c].mNumberChannels = 1;
    list->mBuffers[c].mDataByteSize = static_cast<UInt32>(num_samples * sizeof(float));
    list->mBuffers[c].mData = impl_->scratch[c].data();
  }

  AudioUnitRenderActionFlags flags = 0;
  AudioTimeStamp ts{};
  ts.mSampleTime = static_cast<Float64>(render_position_);
  ts.mFlags = kAudioTimeStampSampleTimeValid;

  const OSStatus err = AudioUnitRender(instance, &flags, &ts, 0,
                                       static_cast<UInt32>(num_samples), list);
  if (err != noErr) {
    last_error_ = "render failed (OSStatus " + std::to_string(err) + ")";
    // The caller's buffer is left untouched: a failing plugin passes audio
    // through rather than emitting whatever was in the scratch buffer.
    return false;
  }

  for (size_t c = 0; c < ch; ++c) {
    std::memcpy(channels[c], impl_->scratch[c].data(), num_samples * sizeof(float));
  }
  render_position_ += num_samples;
  return true;
}

size_t AudioUnitHost::GetLatencySamples() const {
  if (!unit_) return 0;
  Float64 seconds = 0.0;
  UInt32 size = sizeof(seconds);
  if (AudioUnitGetProperty(static_cast<AudioComponentInstance>(unit_),
                           kAudioUnitProperty_Latency, kAudioUnitScope_Global, 0,
                           &seconds, &size) != noErr) {
    return 0;
  }
  if (!(seconds > 0.0)) return 0;
  return static_cast<size_t>(seconds * sample_rate_ + 0.5);
}

size_t AudioUnitHost::GetTailSamples() const {
  if (!unit_) return 0;
  Float64 seconds = 0.0;
  UInt32 size = sizeof(seconds);
  if (AudioUnitGetProperty(static_cast<AudioComponentInstance>(unit_),
                           kAudioUnitProperty_TailTime, kAudioUnitScope_Global, 0,
                           &seconds, &size) != noErr) {
    return 0;
  }
  if (!(seconds > 0.0)) return 0;
  return static_cast<size_t>(seconds * sample_rate_ + 0.5);
}

std::vector<PluginParameter> AudioUnitHost::GetParameters() const {
  std::vector<PluginParameter> out;
  if (!unit_) return out;
  auto instance = static_cast<AudioComponentInstance>(unit_);

  UInt32 size = 0;
  Boolean writable = false;
  if (AudioUnitGetPropertyInfo(instance, kAudioUnitProperty_ParameterList,
                               kAudioUnitScope_Global, 0, &size, &writable) != noErr) {
    return out;
  }
  const size_t count = size / sizeof(AudioUnitParameterID);
  if (count == 0) return out;

  std::vector<AudioUnitParameterID> ids(count);
  if (AudioUnitGetProperty(instance, kAudioUnitProperty_ParameterList,
                           kAudioUnitScope_Global, 0, ids.data(), &size) != noErr) {
    return out;
  }

  for (auto id : ids) {
    // Parameter metadata comes through the property API, keyed by the
    // parameter id in the element slot.
    AudioUnitParameterInfo pinfo{};
    UInt32 isize = sizeof(pinfo);
    if (AudioUnitGetProperty(instance, kAudioUnitProperty_ParameterInfo,
                             kAudioUnitScope_Global, id, &pinfo, &isize) != noErr) {
      continue;
    }
    PluginParameter p;
    p.id = id;
    p.minValue = pinfo.minValue;
    p.maxValue = pinfo.maxValue;
    p.defaultValue = pinfo.defaultValue;
    if ((pinfo.flags & kAudioUnitParameterFlag_HasCFNameString) && pinfo.cfNameString) {
      p.name = CFToString(pinfo.cfNameString);
      if (pinfo.flags & kAudioUnitParameterFlag_CFNameRelease) CFRelease(pinfo.cfNameString);
    } else {
      p.name = pinfo.name;
    }
    out.push_back(std::move(p));
  }
  return out;
}

bool AudioUnitHost::SetParameter(uint32_t id, float value) {
  if (!unit_) return false;
  const OSStatus err = AudioUnitSetParameter(static_cast<AudioComponentInstance>(unit_),
                                             id, kAudioUnitScope_Global, 0, value, 0);
  if (err != noErr) {
    last_error_ = "could not set parameter (OSStatus " + std::to_string(err) + ")";
    return false;
  }
  return true;
}

bool AudioUnitHost::GetParameter(uint32_t id, float& value) const {
  if (!unit_) return false;
  AudioUnitParameterValue v = 0;
  if (AudioUnitGetParameter(static_cast<AudioComponentInstance>(unit_), id,
                            kAudioUnitScope_Global, 0, &v) != noErr) {
    return false;
  }
  value = v;
  return true;
}

bool AudioUnitHost::SetBypassed(bool bypassed) {
  if (!unit_) return false;
  UInt32 v = bypassed ? 1 : 0;
  const OSStatus err = AudioUnitSetProperty(static_cast<AudioComponentInstance>(unit_),
                                            kAudioUnitProperty_BypassEffect,
                                            kAudioUnitScope_Global, 0, &v, sizeof(v));
  if (err != noErr) {
    last_error_ = "plugin does not support bypass (OSStatus " + std::to_string(err) + ")";
    return false;
  }
  bypassed_ = bypassed;
  return true;
}

bool AudioUnitHost::IsBypassed() const { return bypassed_; }

bool AudioUnitHost::SaveState(std::string& out_blob) const {
  if (!unit_) return false;
  CFPropertyListRef plist = nullptr;
  UInt32 size = sizeof(plist);
  if (AudioUnitGetProperty(static_cast<AudioComponentInstance>(unit_),
                           kAudioUnitProperty_ClassInfo, kAudioUnitScope_Global, 0,
                           &plist, &size) != noErr || !plist) {
    last_error_ = "plugin did not provide its state";
    return false;
  }
  CFDataRef data = CFPropertyListCreateData(kCFAllocatorDefault, plist,
                                            kCFPropertyListXMLFormat_v1_0, 0, nullptr);
  CFRelease(plist);
  if (!data) {
    last_error_ = "could not serialise the plugin state";
    return false;
  }
  const UInt8* bytes = CFDataGetBytePtr(data);
  out_blob.assign(reinterpret_cast<const char*>(bytes),
                  static_cast<size_t>(CFDataGetLength(data)));
  CFRelease(data);
  return true;
}

bool AudioUnitHost::RestoreState(const std::string& blob) {
  if (!unit_ || blob.empty()) return false;
  CFDataRef data = CFDataCreate(kCFAllocatorDefault,
                                reinterpret_cast<const UInt8*>(blob.data()),
                                static_cast<CFIndex>(blob.size()));
  if (!data) return false;
  CFPropertyListRef plist =
      CFPropertyListCreateWithData(kCFAllocatorDefault, data, kCFPropertyListImmutable,
                                   nullptr, nullptr);
  CFRelease(data);
  if (!plist) {
    last_error_ = "the stored state is not a valid property list";
    return false;
  }
  const OSStatus err = AudioUnitSetProperty(static_cast<AudioComponentInstance>(unit_),
                                            kAudioUnitProperty_ClassInfo,
                                            kAudioUnitScope_Global, 0, &plist, sizeof(plist));
  CFRelease(plist);
  if (err != noErr) {
    last_error_ = "plugin refused the stored state (OSStatus " + std::to_string(err) + ")";
    return false;
  }
  return true;
}

#else  // not Apple

std::vector<AudioUnitInfo> AudioUnitHost::Discover(uint32_t) { return {}; }
bool AudioUnitHost::ParseIdentifier(const std::string&, uint32_t&, uint32_t&, uint32_t&) { return false; }
AudioUnitHost::AudioUnitHost() = default;
AudioUnitHost::~AudioUnitHost() = default;
bool AudioUnitHost::Load(const std::string&, double, size_t, size_t) {
  last_error_ = "Audio Units are a macOS facility; this platform has none";
  return false;
}
void AudioUnitHost::Unload() {}
bool AudioUnitHost::Process(float* const*, size_t, size_t) { return false; }
size_t AudioUnitHost::GetLatencySamples() const { return 0; }
size_t AudioUnitHost::GetTailSamples() const { return 0; }
std::vector<PluginParameter> AudioUnitHost::GetParameters() const { return {}; }
bool AudioUnitHost::SetParameter(uint32_t, float) { return false; }
bool AudioUnitHost::GetParameter(uint32_t, float&) const { return false; }
bool AudioUnitHost::SetBypassed(bool) { return false; }
bool AudioUnitHost::IsBypassed() const { return false; }
bool AudioUnitHost::SaveState(std::string&) const { return false; }
bool AudioUnitHost::RestoreState(const std::string&) { return false; }

#endif

}  // namespace EchoSoundLab::Plugin
