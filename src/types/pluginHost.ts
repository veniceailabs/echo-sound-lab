export interface IEslAudioNode {
  /** 
   * Unique identifier for this instance of the plugin
   */
  id: string;

  /**
   * The plugin's name (e.g., "native-eq", "au-fabfilter-proq3")
   */
  pluginId: string;

  /**
   * What kind of processor this is.
   *
   * CAPABILITY BOUNDARY. Only 'native' and 'au' can be processed. VST3 is
   * catalogued but NOT hosted: loading one needs a host layer built against
   * the VST 3 SDK, and that layer is not written yet. The SDK itself is MIT,
   * so nothing licensing-related blocks it. See native/VST3_EVALUATION.md.
   *
   * 'vst3' is deliberately absent from this union. A type that admits it would
   * let a VST3 be constructed as a processing node and fail at run time, and
   * the union is exactly the place that should make that impossible.
   * Catalogued VST3 plugins are described by Vst3CatalogueEntry instead, which
   * has no process() at all.
   */
  type: 'native' | 'au';

  /**
   * Process a block of audio. 
   * Mutates the buffer in place or returns a new one.
   */
  process(inputBuffer: Float32Array[], outputBuffer: Float32Array[]): void;

  /**
   * Prepare the node for processing (allocate memory, set sample rate, etc.)
   */
  prepare(sampleRate: number, blockSize: number): void;

  /**
   * Release any resources when the node is destroyed or removed from the graph
   */
  release(): void;

  /**
   * Return the current state as a serialized string (JSON or Base64)
   */
  serialize(): string;

  /**
   * Restore the state from a serialized string
   */
  deserialize(state: string): void;

  /**
   * Return the processing latency in samples
   */
  latency(): number;

  /**
   * Enable or disable bypass mode
   */
  bypass(isBypassed: boolean): void;
}
