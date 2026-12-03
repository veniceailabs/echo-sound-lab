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
import { computeSpectrogram, frameTimeResolutionMs } from '../../../services/dsp/stft';
import { separateStems as eslSeparateStems } from '../../../services/stemSeparation/eslStemSeparator';

/**
 * STFT parameters for lesson analysis. 2048 @ 44.1 kHz gives ~21.5 Hz bins and
 * ~46 ms windows — enough frequency resolution to separate adjacent semitones in
 * the bass register while staying responsive enough to follow a performance.
 * 75% overlap (hop = fftSize/4) satisfies COLA for the Hann window.
 */
const ACADEMY_FFT_SIZE = 2048;
const ACADEMY_HOP_SIZE = ACADEMY_FFT_SIZE / 4;
/** Bounds memory for long songs: ~1000 frames is ~12 s at this hop. */
const ACADEMY_MAX_FRAMES = 1000;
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
  /**
   * Sample rate of the most recently analysed buffer. Needed to report the
   * spectrogram's true time resolution, which depends on the source rate rather
   * than on a hardcoded constant.
   */
  private lastAnalysedSampleRate: number = 44100;
  /**
   * Whether real stem separation ran for the most recent lesson. When false the
   * per-instrument stems are silent and only the unseparated mix was analysed;
   * this is surfaced on the lesson rather than hidden.
   */
  private lastSeparationPerformed: boolean = false;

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

      this.lastAnalysedSampleRate = audioBuffer.sampleRate;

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

      // STAGE 6: Create Learning Paths (Automation coaching)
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
          separationPerformed: this.lastSeparationPerformed,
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
    // This previously returned SILENCE for all four stems, so every lesson the
    // engine produced — notes, tempo, spectrogram, coaching — was derived from an
    // empty signal while reporting success. The repository already contains a
    // working HPSS separator; it is used here.
    try {
      const separated = await eslSeparateStems(audioBuffer);
      this.lastSeparationPerformed = true;
      return {
        vocals: separated.vocals,
        drums: separated.drums,
        bass: separated.bass,
        other: separated.other,
      };
    } catch (error) {
      // HPSS reconstructs stereo through OfflineAudioContext, which is not
      // available in every host. Falling back is acceptable; fabricating silence
      // is not — analysis must still run on the real signal, and the caller must
      // be able to tell that separation did not happen.
      console.warn(
        `[AcademyAudioEngine] Stem separation unavailable for ${lessonId}; ` +
          'analysing the unseparated mix as the "other" stem. Per-instrument ' +
          'analysis will not be available for this lesson.',
        error,
      );
      this.lastSeparationPerformed = false;

      const silent = this.createSilentBuffer(audioBuffer.sampleRate, audioBuffer.length);
      return {
        vocals: silent,
        drums: silent,
        bass: silent,
        other: audioBuffer, // the real, unseparated signal
      };
    }
  }

  /**
   * Analyze a single stem for pitch, intensity, spectral content
   * Sprint 2: Uses fftAnalyzer for frequency domain analysis
   */
  private async analyzeStem(
    stemBuffer: AudioBuffer,
    stemType: 'vocals' | 'drums' | 'bass' | 'other'
  ): Promise<StemAnalysis> {
    // TODO: Implement actual pitch detection
    // For now, extract spectral and waveform data via FFT

    // Analyze waveform (time-domain)
    const waveformData = fftAnalyzer.analyzeWaveform(stemBuffer, 512);

    // Real STFT over the stem. The previous implementation performed no frequency
    // analysis: it found the loudest *time-domain sample* in each block and
    // reported `(sampleIndex / blockSize) * sampleRate` as a frequency, which is a
    // function of where the peak sat in the block rather than of the spectrum. It
    // also reported dB values in a field typed as linear magnitude.
    const channelData = stemBuffer.getChannelData(0);
    const spectrogramFrames = computeSpectrogram(channelData, stemBuffer.sampleRate, {
      fftSize: ACADEMY_FFT_SIZE,
      hopSize: ACADEMY_HOP_SIZE,
      maxFrames: ACADEMY_MAX_FRAMES,
    });

    return {
      stemType,
      frequency: waveformData.rms, // Use RMS as frequency proxy
      notes: [], // TODO: Pitch detection
      midiData: [],
      tablatureData: [],
      intensity: waveformData.peaks,
      spectrogramData: spectrogramFrames, // already bounded by ACADEMY_MAX_FRAMES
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
    // TODO: Implement tempo detection, key detection, chord detection
    // For now, return sensible defaults

    return {
      title: 'Unknown',
      duration: audioBuffer.length / audioBuffer.sampleRate * 1000,
      sampleRate: audioBuffer.sampleRate,
      tempo: 120, // BPM (placeholder)
      timeSignature: {
        numerator: 4,
        denominator: 4,
      },
      key: 'C major', // (placeholder)
      chordProgression: [],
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
    // The spectrogram and waveform are derived from real per-stem analysis. The
    // piano roll and score remain empty pending pitch transcription — see the
    // note below; they are declared empty rather than filled with placeholder
    // content so callers can distinguish "not yet analysed" from "silent".

    // Prefer the stem with actual spectral content. `other` carries the full
    // residual for unseparated input, so it is the best single source when stem
    // separation has not run.
    const spectralSource =
      [otherAnalysis, bassAnalysis, vocalAnalysis, drumsAnalysis].find(
        (a) => a.spectrogramData && a.spectrogramData.length > 0,
      ) ?? otherAnalysis;

    const frames = spectralSource.spectrogramData ?? [];

    // Frequency span actually represented by the analysis, clamped to the
    // configured display range. Reporting the configured 20 Hz–20 kHz when the
    // transform covers a different span would misdescribe the data.
    const analysedMaxHz = frames.length > 0
      ? frames[0].frequencies[frames[0].frequencies.length - 1]
      : this.config.visualizationConfig.spectrogram.freqMax;

    return {
      waveform: {
        samples: [],
        peaks: otherAnalysis.intensity ?? [],
        rms: otherAnalysis.frequency ?? [],
      },
      pianoRoll: {
        notes: [],
        gridSize: 23,
        ticksPerBeat: 480,
      },
      spectrogram: {
        frames,
        freqMin: this.config.visualizationConfig.spectrogram.freqMin,
        freqMax: Math.min(this.config.visualizationConfig.spectrogram.freqMax, analysedMaxHz),
        timeResolution: frameTimeResolutionMs(this.lastAnalysedSampleRate, ACADEMY_HOP_SIZE),
      },
      score: {
        clef: 'treble',
        staffLines: 5,
        notes: [],
        timeSignature: {
          numerator: 4,
          denominator: 4,
        },
        key: 'C major',
      },
    };
  }

  /**
   * Generate Automation-powered learning paths for each stem
   */
  private async generateLearningPaths(
    vocalAnalysis: StemAnalysis,
    drumsAnalysis: StemAnalysis,
    bassAnalysis: StemAnalysis,
    metadata: AudioMetadata
  ): Promise<any[]> {
    // TODO: Generate learning paths based on complexity, key, rhythm patterns
    // For now, return empty array

    return [];
  }

  /**
   * Create a silent audio buffer (for stub implementation)
   */
  private createSilentBuffer(sampleRate: number, length: number): AudioBuffer {
    const context = new (window.AudioContext || (window as any).webkitAudioContext)();
    return context.createBuffer(2, length, sampleRate);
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
