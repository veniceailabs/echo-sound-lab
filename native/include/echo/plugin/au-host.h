#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace EchoSoundLab::Plugin {

/**
 * @brief What a scan learned about one Audio Unit, without instantiating it.
 *
 * Discovery reads metadata only. Instantiation is where plugins hang, demand
 * authorisation, pop dialogs and crash, so the two are deliberately separate
 * operations: a scan can enumerate a machine's plugins in milliseconds and
 * never load a single one.
 */
struct AudioUnitInfo {
  std::string name;          // "Manufacturer: Product", as the component reports it
  std::string manufacturer;
  uint32_t type = 0;         // 'aufx', 'aumu', ...
  uint32_t subtype = 0;
  uint32_t manufacturerId = 0;
  uint32_t version = 0;
  bool sandboxSafe = false;
  std::string identifier;    // "type:subtype:manufacturer", stable across machines
};

/** @brief One parameter of a loaded plugin. */
struct PluginParameter {
  uint32_t id = 0;
  std::string name;
  float minValue = 0.0f;
  float maxValue = 1.0f;
  float defaultValue = 0.0f;
  std::string unit;
};

/**
 * @brief A hosted Audio Unit.
 *
 * Wraps the AudioUnit C API from AudioToolbox directly. No third-party plugin
 * framework: see native/PLUGIN_HOSTING.md for the evaluation behind that.
 *
 * WHAT COUNTS AS HOSTED
 *
 * Discovery is not hosting. This class exists to load an actual component
 * binary, negotiate a stream format with it, push real samples through it, and
 * get real samples back. Everything else -- parameters, state, latency -- hangs
 * off that.
 *
 * FAILURE IS EXPECTED, NOT EXCEPTIONAL
 *
 * Plugins fail to authorise, refuse formats, and crash. Every operation here
 * reports failure through a return value and a reason string rather than
 * throwing or aborting, because one bad plugin must not take down a session.
 */
class AudioUnitHost {
public:
  AudioUnitHost();
  ~AudioUnitHost();

  AudioUnitHost(const AudioUnitHost&) = delete;
  AudioUnitHost& operator=(const AudioUnitHost&) = delete;

  /**
   * @brief Enumerate installed Audio Units of a given type, metadata only.
   * @param type Four-char code, e.g. 'aufx' for effects. 0 for all.
   */
  static std::vector<AudioUnitInfo> Discover(uint32_t type = 0);

  /** @brief Parse "aufx:abcd:efgh" into a description. */
  static bool ParseIdentifier(const std::string& identifier,
                              uint32_t& type, uint32_t& subtype, uint32_t& manufacturer);

  /**
   * @brief Load a component and prepare it for the given format.
   *
   * Instantiation, format negotiation and initialisation happen together
   * because a plugin that cannot be configured is not usable, and leaving a
   * half-configured instance alive is worse than not having one.
   *
   * @return false on any failure; LastError() explains which stage.
   */
  bool Load(const std::string& identifier, double sample_rate,
            size_t max_block_size, size_t channels);

  /** @brief Release the instance. Safe to call when nothing is loaded. */
  void Unload();

  bool IsLoaded() const { return unit_ != nullptr; }

  /**
   * @brief Process one block in place.
   *
   * @param channels Planar channel pointers.
   * @return false if the plugin returned an error; the buffer is left untouched
   *         so a failing plugin passes audio rather than emitting garbage.
   */
  bool Process(float* const* channels, size_t num_channels, size_t num_samples);

  /** @brief Latency the plugin reports, in samples at the loaded rate. */
  size_t GetLatencySamples() const;

  /** @brief Tail time in samples, if the plugin reports one. */
  size_t GetTailSamples() const;

  std::vector<PluginParameter> GetParameters() const;
  bool SetParameter(uint32_t id, float value);
  bool GetParameter(uint32_t id, float& value) const;

  /** @brief Ask the plugin to bypass itself, if it supports that property. */
  bool SetBypassed(bool bypassed);
  bool IsBypassed() const;

  /**
   * @brief The plugin's own state, as an opaque blob.
   *
   * Whatever the plugin considers its state, serialised by the plugin. The host
   * does not interpret it: a plugin's parameters are not always its whole
   * state, and reconstructing from parameters alone loses everything else.
   */
  bool SaveState(std::string& out_blob) const;
  bool RestoreState(const std::string& blob);

  const std::string& LastError() const { return last_error_; }
  const AudioUnitInfo& Info() const { return info_; }

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  void* unit_ = nullptr;
  AudioUnitInfo info_;
  mutable std::string last_error_;

  double sample_rate_ = 48000.0;
  uint64_t render_position_ = 0;
  size_t max_block_ = 512;
  size_t channels_ = 2;
  bool bypassed_ = false;
};

}  // namespace EchoSoundLab::Plugin
