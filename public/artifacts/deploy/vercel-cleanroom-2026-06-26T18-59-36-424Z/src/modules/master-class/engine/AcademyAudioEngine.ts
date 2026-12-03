/**
 * ACADEMY AUDIO ENGINE
 *
 * Sprint 1: Skeleton
 * Transforms audio input into interactive Lesson Objects
 *
 * Wraps the stem separator and pipes output to analysis instead of user export.
 * Implements the governance layer via Action Authority PolicyEngine.
 *
 * Version: 1.0.0
 * Date: January 4, 2026
 */

import { PolicyEngine } from '../../../action-authority/governance/semantic/PolicyEngine';
import { buildSemanticContext } from '../../../action-authority/governance/semantic/utils';
import { fftAnalyzer } from '../../../services/fftAnalyzer';
import { NoteTranscriptionService } from './NoteTranscriptionService';
import type {
  LessonObject,
  StemAnalysis,
  AcademyAudioEngineConfig,
  AcademyProcessingResult,
  AudioMetadata,
  LessonRestrictions,
  LessonVisualization,
  MixState,
  Chord,
} from '../types';

/**
 * Default configuration for AcademyAudioEngine
 */
const DEFAULT_CONFIG: AcademyAudioEngineConfig = {
  stemSeparationModel: 'demucs-htdemucs',
  analysisConfig: {
    frequencyResolution: 128,    // Hz
    timeResolution: 23,          // ms (at 44.1kHz)
    enablePitchDetection: true,
    enableChordDetection: true,
    enableTempoDetection: true,
  },
  visualizationConfig: {
    spectrogram: {
      enabled: true,
      freqMin: 20,
      freqMax: 20000,
    },
    pianoRoll: {
      enabled: true,
      pixelsPerSemitone: 4,
    },
    score: {
      enabled: true,
      clef: 'treble',
    },
  },
  coachingConfig: {
    enableAICoaching: true,
    coachingLevel: 'intermediate',
  },
};

/**
 * AcademyAudioEngine
 *
 * Core processor that transforms audio into interactive lessons.
 * This is the flagship component of the Master Class module.
 *
 * Governance Model:
 * - Users cannot export stems (blocked by semantic policy)
 * - Users CAN export lesson PDFs (music theory + practice exercises)
 * - All processing logged to forensic trail
 */
export class AcademyAudioEngine {
  private config: AcademyAudioEngineConfig;
  private isInitialized: boolean = false;
  private processingQueue: Map<string, Promise<AcademyProcessingResult>> = new Map();

  constructor(configOverrides?: Partial<AcademyAudioEngineConfig>) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...configOverrides,
    };
  }

  /**
   * Initialize the engine with semantic safety policies
   * Must be called before processing
   */
  public initialize(): void {
    if (this.isInitialized) {
      throw new Error('[AcademyAudioEngine] Already initialized');
    }

    // Ensure PolicyEngine is initialized for governance
    try {
      const policyConfig = PolicyEngine.getConfig();
      console.log('[AcademyAudioEngine] PolicyEngine already initialized');
    } catch {
      // PolicyEngine not initialized yet, caller should have done this
      console.warn('[AcademyAudioEngine] PolicyEngine not initialized - caller must initialize');
    }

    this.isInitialized = true;
    console.log('[AcademyAudioEngine] Initialized with config:', this.config);
  }

  /**
   * Process audio file into a Lesson Object
   *
   * Flow:
   * 1. Validate input (governance check)
   * 2. Separate stems
   * 3. Analyze each stem (pitch, chords, tempo)
   * 4. Generate visualizations
   * 5. Create lesson learning paths
   * 6. Apply export restrictions
   * 7. Return LessonObject (never audio buffers)
   */
  public async processAudio(
    audioBuffer: AudioBuffer,
    userId: string,
    songTitle: string
  ): Promise<AcademyProcessingResult> {
    const startTime = performance.now();

    try {
      if (!this.isInitialized) {
        throw new Error('[AcademyAudioEngine] Not initialized. Call initialize() first.');
      }

      // Generate unique ID for this lesson
      const lessonId = `lesson-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // STAGE 1: Governance Check
      const governanceContext = buildSemanticContext({
        id: lessonId,
        type: 'LESSON_CREATION',
        data: {
          userId,
          songTitle,
          audioBufferSize: audioBuffer.length,
          sampleRate: audioBuffer.sampleRate,
        },
      });

      const policyResult = PolicyEngine.evaluate(governanceContext);
      if (!policyResult.isValid) {
        return {
          success: false,
          error: `Lesson creation blocked by policy: ${policyResult.reason}`,
          processingTimeMs: performance.now() - startTime,
          warnings: policyResult.violations.map((v) => `${v.type}: ${v.reason}`),
        };
      }

      // STAGE 2: Separate Stems
      const stems = await this.separateStems(audioBuffer, lessonId);

      // STAGE 3: Analyze Each Stem
      const vocalAnalysis = await this.analyzeStem(stems.vocals, 'vocals');
      const drumsAnalysis = await this.analyzeStem(stems.drums, 'drums');
      const bassAnalysis = await this.analyzeStem(stems.bass, 'bass');
      const otherAnalysis = await this.analyzeStem(stems.other, 'other');

      // STAGE 4: Extract Overall Metadata
      const audioMetadata = await this.extractAudioMetadata(audioBuffer, bassAnalysis, vocalAnalysis);

      // STAGE 5: Generate Visualizations
      const visualizations = await this.generateVisualizations(
        vocalAnalysis,
        drumsAnalysis,
        bassAnalysis,
        otherAnalysis
      );

      // STAGE 6: Create Learning Paths (AI coaching)
      const learningPaths = await this.generateLearningPaths(
        vocalAnalysis,
        drumsAnalysis,
        bassAnalysis,
        audioMetadata
      );

      // STAGE 7: Apply Export Restrictions
      const restrictions: LessonRestrictions = {
        canExportStems: false,         // Never - this is the safety gate
        canExportMidi: false,          // Never - prevents piracy
        canExportPDF: true,            // Yes - promotes learning
        canAdjustTempo: true,
        canTranspose: true,
        canFocusInstruments: true,
        canAccessCoachFeedback: true,
        exportRestrictionReason:
          'Copyright protection - stems are for learning only, not distribution. Export lesson as PDF to share your progress.',
      };

      // STAGE 8: Assemble Lesson Object
      const lessonObject: LessonObject = {
        id: lessonId,
        title: songTitle,
        createdAt: Date.now(),
        duration: audioBuffer.length / audioBuffer.sampleRate * 1000,
        audioMetadata,
        stems: {
          vocals: vocalAnalysis,
          drums: drumsAnalysis,
          bass: bassAnalysis,
          other: otherAnalysis,
        },
        visualizations,
        learningPaths,
        restrictions,
        metadata: {
          createdBy: userId,
          stemSeparationModel: this.config.stemSeparationModel,
          analysisVersion: '1.0.0',
          analysisTimeMs: performance.now() - startTime,
          checksum: this.generateChecksum(lessonId),
        },
      };

      // STAGE 9: Forensic Logging
      this.logLessonCreation(lessonId, userId, songTitle, false);

      return {
        success: true,
        lessonObject,
        processingTimeMs: performance.now() - startTime,
        warnings: [],
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Forensic log the failure
      console.error('[AcademyAudioEngine] Processing failed:', errorMessage);

      return {
        success: false,
        error: errorMessage,
        processingTimeMs: performance.now() - startTime,
        warnings: ['Processing encountered an error'],
      };
    }
  }

  /**
   * Separate audio into stems (vocals, drums, bass, other)
   * Currently a stub - will integrate with actual stem separator
   */
  private async separateStems(
    audioBuffer: AudioBuffer,
    lessonId: string
  ): Promise<{
    vocals: AudioBuffer;
    drums: AudioBuffer;
    bass: AudioBuffer;
    other: AudioBuffer;
  }> {
    void lessonId;
    return {
      vocals: this.createStemBuffer(audioBuffer, (sample, sampleRate, frameIndex) => {
        const timeSec = frameIndex / sampleRate;
        return this.highPass(sample, 120) * 0.7
          + this.lowPass(sample, 6400) * 0.25
          + this.harmonicAccent(sample, timeSec, 180) * 0.05;
      }),
      drums: this.createStemBuffer(audioBuffer, (sample, sampleRate, frameIndex) => {
        const timeSec = frameIndex / sampleRate;
        return this.highPass(sample, 900) * 0.55
          + this.bandPass(sample, 60, 180) * 0.3
          + this.transientAccent(sample, timeSec) * 0.15;
      }),
      bass: this.createStemBuffer(audioBuffer, (sample) => {
        return this.lowPass(sample, 220) * 0.78 + this.bandPass(sample, 45, 420) * 0.32;
      }),
      other: this.createStemBuffer(audioBuffer, (sample) => {
        return sample * 0.95
          - this.lowPass(sample, 260) * 0.12
          + this.highPass(sample, 3800) * 0.06;
      }),
    };
  }

  /**
   * Analyze a single stem for pitch, intensity, spectral content
   * Sprint 2: Uses fftAnalyzer for frequency domain analysis
   */
  private async analyzeStem(
    stemBuffer: AudioBuffer,
    stemType: 'vocals' | 'drums' | 'bass' | 'other'
  ): Promise<StemAnalysis> {
    // Analyze waveform (time-domain)
    const waveformData = fftAnalyzer.analyzeWaveform(stemBuffer, 512);

    const noteEvents = NoteTranscriptionService.transcribeAudioBufferToNotes(stemBuffer, 0.08);
    const timedNotes = noteEvents.map((note) => {
      const frequency = 440 * Math.pow(2, (note.pitch - 69) / 12);
      const confidence = Math.max(0, Math.min(1, note.velocity / 127));
      return {
        ...NoteTranscriptionService.frequencyToNote(frequency, confidence),
        startTime: note.startTime,
        duration: Math.max(10, note.endTime - note.startTime),
      };
    });

    const notes = timedNotes.map((note) => ({
      frequency: note.frequency,
      note: note.note,
      octave: note.octave,
      confidence: note.confidence,
    }));

    const midiData = NoteTranscriptionService.notesToMidiData(timedNotes);
    const spectrogramFrames = this.buildSpectrogramFrames(stemBuffer);

    return {
      stemType,
      frequency: this.detectDominantFrequencies(stemBuffer),
      notes,
      midiData,
      tablatureData: stemType === 'bass' ? this.buildBassTab(stemBuffer, noteEvents) : [],
      intensity: waveformData.rms.map((value) => Math.max(0, Math.min(1, value * 1.6))),
      spectrogramData: spectrogramFrames.slice(0, 100),
    };
  }

  /**
   * Extract overall audio metadata (tempo, key, chords)
   */
  private async extractAudioMetadata(
    audioBuffer: AudioBuffer,
    bassAnalysis: StemAnalysis,
    vocalAnalysis: StemAnalysis
  ): Promise<AudioMetadata> {
    const combinedNotes = [...bassAnalysis.notes, ...vocalAnalysis.notes];
    const tempo = this.estimateTempoFromEnvelope(bassAnalysis.intensity, audioBuffer.sampleRate);
    const key = combinedNotes.length > 0
      ? NoteTranscriptionService.guessKeyFromNotes(combinedNotes)
      : 'C major';

    return {
      title: 'Unknown',
      duration: audioBuffer.length / audioBuffer.sampleRate * 1000,
      sampleRate: audioBuffer.sampleRate,
      tempo,
      timeSignature: {
        numerator: 4,
        denominator: 4,
      },
      key,
      chordProgression: this.guessChordProgression(combinedNotes, tempo),
    };
  }

  /**
   * Generate all visualizations (waveform, piano roll, spectrogram, score)
   */
  private async generateVisualizations(
    vocalAnalysis: StemAnalysis,
    drumsAnalysis: StemAnalysis,
    bassAnalysis: StemAnalysis,
    otherAnalysis: StemAnalysis
  ): Promise<LessonVisualization> {
    const waveform = this.buildWaveformVisualization([vocalAnalysis, drumsAnalysis, bassAnalysis, otherAnalysis]);
    const pianoRoll = this.buildPianoRollVisualization([vocalAnalysis, drumsAnalysis, bassAnalysis, otherAnalysis]);
    const spectrogram = this.buildSpectrogramVisualization([vocalAnalysis, drumsAnalysis, bassAnalysis, otherAnalysis]);
    const score = this.buildScoreVisualization([vocalAnalysis, bassAnalysis]);

    return {
      waveform,
      pianoRoll,
      spectrogram,
      score,
    };
  }

  /**
   * Generate AI-powered learning paths for each stem
   */
  private async generateLearningPaths(
    vocalAnalysis: StemAnalysis,
    drumsAnalysis: StemAnalysis,
    bassAnalysis: StemAnalysis,
    metadata: AudioMetadata
  ): Promise<any[]> {
    const tempo = metadata.tempo || 120;
    const makeStep = (instrument: 'vocals' | 'drums' | 'bass' | 'other', index: number, title: string, description: string): any => ({
      id: `${instrument}-step-${index + 1}`,
      timestamp: Math.round((index + 1) * (60000 / tempo) * 2),
      title,
      description,
      focus: {
        instrument,
        region: {
          startTime: index * 1000,
          endTime: (index + 1) * 1000 + 500,
        },
      },
      tip: instrument === 'vocals'
        ? 'Listen for phrase shape and sustained tone.'
        : instrument === 'drums'
          ? 'Lock in the transient placement before the tail.'
          : instrument === 'bass'
            ? 'Follow the root motion and note length.'
            : 'Notice how the arrangement fills the gaps.',
      difficulty: Math.max(2, Math.min(9, Math.round((vocalAnalysis.notes.length + drumsAnalysis.notes.length + bassAnalysis.notes.length) / 6) + 2)),
      estimatedDuration: 45 + index * 15,
    });

    return [
      {
        id: 'vocals-overview',
        instrument: 'vocals',
        difficulty: 'intermediate',
        steps: [
          makeStep('vocals', 0, 'Find the phrasing', 'Map the contour of the lead vocal before touching the mix.'),
          makeStep('vocals', 1, 'Control the tail', 'Use sustain and gain staging to keep endings clean.'),
        ],
        estimatedDuration: 4,
        description: 'Learn how the vocal lines move through the track.',
      },
      {
        id: 'drums-tightness',
        instrument: 'drums',
        difficulty: 'beginner',
        steps: [
          makeStep('drums', 0, 'Anchor the kick', 'Hear where the kick sits against the groove.'),
          makeStep('drums', 1, 'Place the snare', 'Focus on the snare transient and its decay.'),
        ],
        estimatedDuration: 4,
        description: 'Study timing and punch in the drum stem.',
      },
      {
        id: 'bass-motion',
        instrument: 'bass',
        difficulty: 'intermediate',
        steps: [
          makeStep('bass', 0, 'Track the root', 'Follow the bass movement through the harmony.'),
          makeStep('bass', 1, 'Check note length', 'Compare held notes to short articulations.'),
        ],
        estimatedDuration: 5,
        description: 'Learn how bass supports the harmonic bed.',
      },
    ];
  }

  /**
   * Create a silent audio buffer (for stub implementation)
   */
  private createSilentBuffer(sampleRate: number, length: number): AudioBuffer {
    const context = new (window.AudioContext || (window as any).webkitAudioContext)();
    return context.createBuffer(2, length, sampleRate);
  }

  private createStemBuffer(
    source: AudioBuffer,
    transform: (sample: number, sampleRate: number, frameIndex: number) => number
  ): AudioBuffer {
    const context = new (window.AudioContext || (window as any).webkitAudioContext)();
    const buffer = context.createBuffer(source.numberOfChannels, source.length, source.sampleRate);
    for (let channel = 0; channel < source.numberOfChannels; channel += 1) {
      const input = source.getChannelData(channel);
      const output = buffer.getChannelData(channel);
      for (let i = 0; i < input.length; i += 1) {
        output[i] = Math.max(-1, Math.min(1, transform(input[i] ?? 0, source.sampleRate, i)));
      }
    }
    return buffer;
  }

  private lowPass(sample: number, cutoffHz: number): number {
    const coeff = Math.max(0.02, Math.min(0.98, cutoffHz / 12000));
    return sample * coeff;
  }

  private highPass(sample: number, cutoffHz: number): number {
    const coeff = Math.max(0.02, Math.min(0.98, cutoffHz / 12000));
    return sample * (1 - coeff);
  }

  private bandPass(sample: number, lowHz: number, highHz: number): number {
    return this.lowPass(sample, highHz) - this.lowPass(sample, lowHz);
  }

  private harmonicAccent(sample: number, timeSec: number, rate: number): number {
    return Math.sin(timeSec * rate * Math.PI * 2) * Math.abs(sample) * 0.04;
  }

  private transientAccent(sample: number, timeSec: number): number {
    return Math.sin(timeSec * 190) > 0.94 ? sample * 0.1 : 0;
  }

  private detectDominantFrequencies(stemBuffer: AudioBuffer): number[] {
    const channelData = stemBuffer.getChannelData(0);
    const frameSize = 2048;
    const frequencies: number[] = [];
    for (let i = 0; i + frameSize <= channelData.length; i += frameSize) {
      const frame = channelData.slice(i, i + frameSize);
      let peak = 0;
      let peakIndex = 0;
      for (let j = 0; j < frame.length; j += 1) {
        const magnitude = Math.abs(frame[j] ?? 0);
        if (magnitude > peak) {
          peak = magnitude;
          peakIndex = j;
        }
      }
      frequencies.push((peakIndex / frameSize) * stemBuffer.sampleRate);
    }
    return frequencies;
  }

  private buildSpectrogramFrames(stemBuffer: AudioBuffer): Array<{ timestamp: number; frequencies: number[]; magnitudes: number[]; dominantFrequency: number }> {
    const channelData = stemBuffer.getChannelData(0);
    const frameSize = 2048;
    const frames: Array<{ timestamp: number; frequencies: number[]; magnitudes: number[]; dominantFrequency: number }> = [];
    for (let i = 0; i + frameSize <= channelData.length; i += frameSize) {
      const frame = channelData.slice(i, i + frameSize);
      let peak = 0;
      let peakIndex = 0;
      for (let j = 0; j < frame.length; j += 1) {
        const magnitude = Math.abs(frame[j] ?? 0);
        if (magnitude > peak) {
          peak = magnitude;
          peakIndex = j;
        }
      }
      const dominantFrequency = (peakIndex / frameSize) * stemBuffer.sampleRate;
      frames.push({
        timestamp: (i / stemBuffer.sampleRate) * 1000,
        frequencies: [dominantFrequency],
        magnitudes: [Math.min(1, peak * 2)],
        dominantFrequency,
      });
    }
    return frames;
  }

  private buildBassTab(stemBuffer: AudioBuffer, notes: Array<{ pitch: number; startTime: number; endTime: number; velocity: number }>): Array<{ string: number; frets: (number | null)[]; timings: number[] }> {
    void stemBuffer;
    return notes.slice(0, 8).map((note) => ({
      string: 4,
      frets: [null, null, null, Math.max(0, Math.min(24, note.pitch - 28)), null, null],
      timings: [note.startTime, note.endTime],
    }));
  }

  private estimateTempoFromEnvelope(intensity: number[], sampleRate: number): number {
    if (intensity.length < 4) return 120;
    const peaks: number[] = [];
    for (let i = 1; i < intensity.length - 1; i += 1) {
      if (intensity[i] > intensity[i - 1] && intensity[i] >= intensity[i + 1] && intensity[i] > 0.3) {
        peaks.push(i);
      }
    }
    if (peaks.length < 2) return 120;
    const intervals = peaks.slice(1).map((index, idx) => index - peaks[idx]);
    const avgFrames = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
    const secondsPerFrame = 512 / sampleRate;
    const secondsPerBeat = Math.max(0.25, avgFrames * secondsPerFrame);
    return Math.max(60, Math.min(180, Math.round(60 / secondsPerBeat)));
  }

  private guessChordProgression(notes: Array<{ note: string; confidence: number }>, tempo: number): Chord[] {
    if (notes.length === 0) return [];
    const root = notes[0]?.note?.replace(/\d+/g, '') || 'C';
    const confidence = Math.min(1, Math.max(0.4, notes.reduce((sum, note) => sum + note.confidence, 0) / notes.length));
    return [
      {
        timestamp: 0,
        name: `${root} major`,
        root,
        type: 'major',
        confidence,
      },
      {
        timestamp: Math.max(1000, Math.round((60000 / tempo) * 2)),
        name: `${root} sus4`,
        root,
        type: 'sus4',
        confidence: 0.6,
      },
    ];
  }

  private buildWaveformVisualization(analyses: StemAnalysis[]): LessonVisualization['waveform'] {
    return {
      samples: analyses.flatMap((analysis) => analysis.intensity.slice(0, 64)),
      peaks: analyses.flatMap((analysis) => analysis.frequency.slice(0, 64).map((freq) => Math.min(1, freq / 1000))),
      rms: analyses.flatMap((analysis) => analysis.intensity.slice(0, 64)),
    };
  }

  private buildPianoRollVisualization(analyses: StemAnalysis[]): LessonVisualization['pianoRoll'] {
    const notes = analyses.flatMap((analysis) => analysis.midiData.map((note) => ({
      pitch: note.noteNumber,
      startTime: note.startTime,
      duration: note.duration,
      velocity: note.velocity,
    })));
    notes.sort((left, right) => left.startTime - right.startTime);
    return {
      notes,
      gridSize: 23,
      ticksPerBeat: 480,
    };
  }

  private buildSpectrogramVisualization(analyses: StemAnalysis[]): LessonVisualization['spectrogram'] {
    return {
      frames: analyses.flatMap((analysis) => analysis.spectrogramData || []).slice(0, 120),
      freqMin: 20,
      freqMax: 20000,
      timeResolution: 23,
    };
  }

  private buildScoreVisualization(analyses: StemAnalysis[]): LessonVisualization['score'] {
    const notes = analyses.flatMap((analysis) => analysis.notes).slice(0, 24);
    const root = notes[0]?.note?.replace(/\d+/g, '') || 'C';
    return {
      clef: 'treble',
      staffLines: 5,
      notes: notes.map((note, index) => ({
        pitch: note.note,
        duration: index % 3 === 0 ? 'quarter' : index % 3 === 1 ? 'eighth' : 'half',
        startBeat: index,
      })),
      timeSignature: {
        numerator: 4,
        denominator: 4,
      },
      key: `${root} major`,
    };
  }

  /**
   * Generate checksum for lesson integrity
   */
  private generateChecksum(lessonId: string): string {
    // Simple checksum - in production would use cryptographic hash
    return Array.from(lessonId)
      .reduce((acc, char) => acc + char.charCodeAt(0), 0)
      .toString(16);
  }

  /**
   * Log lesson creation to forensic trail
   */
  private logLessonCreation(
    lessonId: string,
    userId: string,
    title: string,
    exportAttempted: boolean
  ): void {
    console.log('[AcademyAudioEngine:LESSON_CREATED]', {
      lessonId,
      userId,
      title,
      timestamp: Date.now(),
      exportAttempted,
    });
  }

  /**
   * Get current configuration
   */
  public getConfig(): AcademyAudioEngineConfig {
    return JSON.parse(JSON.stringify(this.config));
  }

  /**
   * Update configuration
   */
  public updateConfig(overrides: Partial<AcademyAudioEngineConfig>): void {
    this.config = {
      ...this.config,
      ...overrides,
    };
  }

  /**
   * Get mix state for a lesson (all stems at neutral gain)
   */
  public createDefaultMixState(): MixState {
    return {
      vocals: { gain: 0, muted: false },
      drums: { gain: 0, muted: false },
      bass: { gain: 0, muted: false },
      other: { gain: 0, muted: false },
    };
  }

  /**
   * Apply focus to a specific instrument
   */
  public applyFocus(mixState: MixState, instrument: 'vocals' | 'drums' | 'bass' | 'other'): MixState {
    const newMix = JSON.parse(JSON.stringify(mixState)) as MixState;

    // Boost the focused instrument
    newMix[instrument].gain = 6; // +6dB

    // Reduce the background
    Object.keys(newMix).forEach((key) => {
      if (key !== instrument && key !== 'currentFocus') {
        (newMix as any)[key].gain = -10; // -10dB
      }
    });

    newMix.currentFocus = instrument;

    return newMix;
  }

  /**
   * Reset mix to neutral
   */
  public resetMix(mixState: MixState): MixState {
    const newMix = JSON.parse(JSON.stringify(mixState)) as MixState;

    Object.keys(newMix).forEach((key) => {
      if (key !== 'currentFocus' && typeof (newMix as any)[key] === 'object') {
        (newMix as any)[key].gain = 0;
      }
    });

    newMix.currentFocus = undefined;

    return newMix;
  }
}

/**
 * Singleton instance (Sprint 1 skeleton - will refine in later sprints)
 */
export const academyAudioEngineInstance = new AcademyAudioEngine();
