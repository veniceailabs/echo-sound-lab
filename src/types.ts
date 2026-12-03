import { GenreProfile } from './services/genreProfiles';
import type { PhaseCMasteringAnalysis } from './services/master/phaseCMastering';
import type { SessionNarrativeAnalysis } from './services/finishing/sessionNarrativeEngine';
import type { PerceptualConsequenceAnalysis } from './services/finishing/perceptualConsequenceEngine';
import type { ReferenceWorldAnalysis } from './services/finishing/referenceWorldEngine';

// Re-export feature type modules.
//
// `src/types/index.ts` already re-exported all nine of these, but a file beats a
// directory in module resolution, so every `from '../types'` import resolved
// here — where only two were re-exported. Types that existed and were correctly
// declared (HardwareProfile, ESLStudio, AcousticProfile, VisionProviderConfig,
// and the agent/memory/plugin-host types) were therefore unreachable to their
// consumers. Kept in sync with `./types/index.ts`.
export * from './types/abVariant';
export * from './types/audioFingerprint';
export * from './types/knowledgeEngine';
export * from './types/benchmark';
export * from './types/blindListening';
export * from './types/execution-contract';
export * from './types/knowledgeGraph';
export * from './types/eslSession';
export * from './types/eslStudio';
export * from './types/eslMemory';
export * from './types/eslAgents';
export * from './types/pluginHost';

export type ProcessingMode = 'default' | 'vocal_presence';
export type EngineMode = 'FRIENDLY' | 'ADVANCED';
export type PreservationMode = 'preserve' | 'balanced' | 'competitive';

export type HookStatus = 'draft' | 'rendering' | 'ready' | 'failed';
export type VideoStyle = 'Noir' | 'Glitch' | 'Cinematic' | 'Abstract';

export interface VideoScene {
  id: string;
  startTime: number; // Seconds
  endTime: number;
  style: VideoStyle;
  prompt: string;
  reactivity: number; // 0.0 - 1.0
  caption?: string;
}

export interface AnimateArtRequest {
  sourceImageUrl?: string;
  previewUrl?: string;
  songId?: string;
  prompt?: string;
  style?: 'cinematic' | 'abstract' | 'lyric' | 'performance';
  durationSeconds?: number;
}

export interface HookAsset {
  id: string;
  title: string;
  status: HookStatus;
  createdAt: string;
  durationSeconds: number;
  previewUrl?: string;
  imageUrl?: string;
}

export interface AudioMetrics {
  rms: number;
  peak: number;
  crestFactor: number;
  spectralCentroid: number;
  spectralRolloff: number;
  duration: number;
  spectralBalance?: {
    low: number;      // 20-150Hz
    lowMid: number;   // 150-500Hz
    mid: number;      // 500-2kHz
    highMid: number;  // 2-5kHz
    high: number;     // 5kHz+
  };
  lufs?: {
    integrated: number;
    shortTerm: number;
    momentary: number;
    loudnessRange: number;
    truePeak: number;
  };

  // PROFESSIONAL DIAGNOSTICS (NEW)
  advancedMetrics?: {
    // Loudness consistency (how steady is the loudness over time?)
    loudnessConsistency?: number; // 0-100, higher = more consistent
    loudnessVariance?: number;    // dB, variance across track
    loudnessFloor?: number;       // dB, minimum loudness point
    loudnessPeaks?: number;       // count of brief loud moments

    // Frequency-specific dynamics
    dynamicsPerBand?: {
      subBass: number;          // 20-60Hz
      bass: number;             // 60-250Hz
      lowMid: number;           // 250-500Hz
      mid: number;              // 500-2kHz
      highMid: number;          // 2-5kHz
      presence: number;         // 5-8kHz
      brilliance: number;       // 8-16kHz
    };

    // Phase & Stereo quality
    monoCompatibility?: number;   // 0-100, how well it works in mono
    phaseCoherence?: number;      // 0-100, phase stability
    stereoWidth?: number;         // 0-100, perceived stereo width
    stereoImbalance?: number;     // dB, L-R level difference

    // Transient characteristics
    transientSharpness?: number;  // 0-100, attack sharpness
    transientSustain?: number;    // 0-100, sustain quality
    transientDecay?: number;      // 0-100, decay smoothness
    transientCount?: number;      // estimated number of transients

    // Distortion & clipping
    clippingProbability?: number; // 0-100, likelihood of clipping on playback
    harmonicDistortion?: number;  // dB, estimated distortion level
    intermodulationDistortion?: number; // dB, IMD level

    // Frequency masking
    maskingIndex?: number;        // 0-100, how much frequency masking
    maskingFrequencies?: number[]; // frequencies being masked

    // Platform predictions
    platformPredictions?: {
      spotify?: string;          // "Loud" | "Normal" | "Quiet"
      appleMusic?: string;
      youtube?: string;
      earbuds?: string;          // "Thin" | "Balanced" | "Boomy"
      headphones?: string;
      carSpeakers?: string;
    };
  };
}

import type { EliteEngineerProfileId } from './services/finishing/eliteEngineerProfiles';

export interface ProcessingConfig {
  inputTrimDb?: number;
  outputTrimDb?: number;
  mode?: ProcessingMode;
  targetGainDb?: number;
  eq?: EQSettings;
  compression?: Partial<CompressionPreset>;
  limiter?: LimiterConfig;
  gateExpander?: GateExpanderConfig;
  truePeakLimiter?: TruePeakLimiterConfig;
  clipper?: ClipperConfig;
  saturation?: SaturationConfig;
  multibandCompression?: MultibandCompressionConfig;
  motionReverb?: ReverbConfig;
  delay?: DelayConfig;
  transientShaper?: TransientShaperConfig;
  stereoImager?: StereoImagerConfig;
  deEsser?: DeEsserConfig;
  dynamicEq?: DynamicEQConfig;
  colorFilter?: ColorFilterType;
  pitch?: PitchCorrectionConfig;
  eliteProfile?: EliteEngineerProfileId;
  /**
   * Set by `applyEliteHeuristics` to record which profile's heuristics are
   * already baked into this config. Present only on derived configs; it makes
   * re-application a detectable no-op rather than a compounding gain error.
   * Not a user-facing setting.
   */
  eliteHeuristicsApplied?: EliteEngineerProfileId;
}

export type LiveProcessingConfig = Omit<ProcessingConfig, 'targetGainDb' | 'compression' | 'limiter'> & {
    compression?: Partial<CompressionPreset>;
    limiter?: LimiterConfig;
};

export type PitchKey =
  | 'C' | 'C#' | 'D' | 'D#' | 'E' | 'F' | 'F#' | 'G' | 'G#' | 'A' | 'A#' | 'B';

export type PitchScale = 'major' | 'minor' | 'chromatic';

export interface PitchCorrectionConfig {
  enabled: boolean;
  mode: 'chromatic' | 'scale';
  key?: PitchKey | null;
  scale?: PitchScale | null;
  retuneSpeed: number; // 0-100 (lower = faster)
  humanize: number; // 0-100
  strength: number; // 0-100
  formantPreserve: boolean;
}

export interface CompressionPreset {
  id?: string;
  name?: string;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  makeupGain?: number;
  /**
   * Knee width in dB. Consumed by `advancedDsp.ts` via
   * `comp.knee.value = config.knee`, but absent from this type, so any preset
   * specifying a soft knee failed to typecheck despite the engine supporting it.
   */
  knee?: number;
}

export interface LimiterConfig {
  threshold: number;
  release: number;
  /**
   * Limiting ratio. Optional because the engine already treats it as such —
   * `setLimiter` applies `config.limiter?.ratio ?? 10` — so requiring it here
   * contradicted the runtime and forced callers to state a value the engine
   * would have defaulted anyway. Absent means the engine default.
   */
  ratio?: number;
  attack?: number;
}

export interface SaturationConfig {
  /**
   * `transformer` is implemented as a distinct asymmetric curve in
   * `CustomSaturation.transformerSaturation` (customDsp.ts) and accepted by the
   * offline chain's `setSaturation`. It was absent from this union, so the
   * offline branch selecting it was unreachable and the mode could never be
   * chosen. The live Web Audio path has no transformer node and maps it to
   * `console` (see `AudioEngine.setSaturation`).
   */
  type: 'tape' | 'tube' | 'transformer' | 'digital' | 'density' | 'console' | 'spiral' | 'channel' | 'totape' | 'purestdrive';
  amount: number;
  mix?: number;
  // Optional grit bed for silent passages (0-1 intensity).
  analogFloor?: number;
}

export interface GateExpanderConfig {
  enabled: boolean;
  threshold: number; // dB
  ratio: number; // >1 = downward expansion
  attack: number; // seconds
  release: number; // seconds
  range: number; // max attenuation in dB
}

export interface TruePeakLimiterConfig {
  enabled: boolean;
  ceiling: number; // dBFS
  oversampleFactor?: number;
}

export interface ClipperConfig {
  enabled: boolean;
  threshold: number; // dBFS
  softness: number; // 0-1
}

export interface MultibandCompressionConfig {
    low: Partial<CompressionPreset>;
    mid: Partial<CompressionPreset>; 
    high: Partial<CompressionPreset>;
    crossovers: [number, number]; 
}

export interface ReverbConfig {
  mix: number; 
  decay: number; 
  preDelay: number; 
  motion?: {
      bpm: number;
      depth: number; 
  };
  duckingAmount?: number;
}

export interface DelayConfig {
  time: number; 
  feedback: number; 
  mix: number; 
}

export interface TransientShaperConfig {
    attack: number; 
    sustain: number; 
    mix: number; 
}

export interface StereoImagerConfig {
    lowWidth: number; 
    midWidth: number; 
    highWidth: number; 
    crossovers: [number, number];
    vocalShield?: {
      enabled: boolean;
      lowHz?: number;
      highHz?: number;
      reduction?: number; // 0-1
    };
}

export interface DeEsserConfig {
    frequency: number; 
    threshold: number; 
    amount: number; 
}

export interface DynamicEQBand {
    id: string; 
    frequency: number;
    gain: number;
    q: number;
    threshold: number;
    attack: number; 
    release: number; 
    type: 'peaking' | 'lowshelf' | 'highshelf';
    mode: 'compress' | 'expand'; 
    enabled: boolean; 
}

export type DynamicEQConfig = DynamicEQBand[];

export type SSCConfidenceLevel = 'certain' | 'derived' | 'heuristic';
export type SSCActionability = 'none';

export interface SSCScanEntry {
  id: string;
  label: string;
  active: boolean;
  reason: string;
  confidenceLevel: SSCConfidenceLevel;
  value?: number | string | boolean | null;
  defaultValue?: number | string | boolean | null;
  bounds?: { min?: number; max?: number; step?: number };
}

export interface SSCUITab {
  id: string;
  label: string;
  active: boolean;
  confidenceLevel: SSCConfidenceLevel;
}

export interface SSCUIScan {
  activeMode: string;
  tabs: SSCUITab[];
}

export interface SSCScan {
  session: {
    id: string;
    timestamp: number;
    mode: 'read-only';
    actionability: SSCActionability;
  };
  processingOrder: string;
  sanitizedConfig: ProcessingConfig;
  processors: SSCScanEntry[];
  controls: SSCScanEntry[];
  noOp: boolean;
  noOpReasons: Array<{ id: string; reason: string; confidenceLevel: SSCConfidenceLevel }>;
  constraints: string[];
  affordances: string[];
  notes: Array<{ level: 'info' | 'warn'; message: string; confidenceLevel: SSCConfidenceLevel }>;
  ui?: SSCUIScan;
}

export type ColorFilterType = 'Dawn Glow' | 'Venice Blue' | 'Jellyfish Warmth' | 'Amber Tape' | 'Noir Filter' | 'Buffalo Snow' | 'None';
export type VeniceColorPreset = 'DawnGlow' | 'VeniceBlue' | 'JellyfishWarmth';

export type EQSettings = EQBand[];

export interface EQBand {
  frequency: number;
  gain: number;
  /**
   * Filter shape. These are exactly the shapes `mapFilterType` in audioEngine
   * resolves to a real BiquadFilterType; the union was previously narrower than
   * the engine's actual capability, so valid lowpass/highpass bands were type
   * errors despite being fully supported at runtime.
   */
  type: 'lowshelf' | 'peaking' | 'highshelf' | 'lowpass' | 'highpass' | 'bandpass' | 'notch';
  q?: number;
}

export interface MixSignature {
    tonalBalance: { 
        low: number;    
        lowMid: number; 
        mid: number;    
        highMid: number;
        high: number;   
    };
    stereoWidth: {
        low: number;
        mid: number;
        high: number;
    };
    dynamics: {
        rms: number;
        peak: number;
        crestFactor: number;
    };
    character: {
        brightness: number;
        warmth: number;
    };
}

export interface MixIntent {
    eqAdjustment: EQSettings;
    dynamicProcessing: { 
        thresholdOffset: number; 
        ratio: number;
        makeupGain: number;
    };
    stereoWidthOffset: number; 
    reverbRequest: {
        mix: number;
        type: 'room' | 'hall' | 'plate';
    } | null;
    description: string;
}

export type ExportFormat = "WAV" | "MP3" | "FLAC";

export interface Stem {
  id: string;
  name: string;
  type: string;
  buffer: AudioBuffer;
  metrics: AudioMetrics;
  config: any;
}
export interface Suggestion { id: string; isSelected: boolean; parameters: any; description: string; category: string; }

export type MixReadiness = 'raw_demo' | 'in_progress' | 'pre_master' | 'finished_master';

export interface AnalysisResult {
    metrics: AudioMetrics;
    // NEW: Use unified ProcessingAction instead of Suggestion
    actions: ProcessingAction[];
    // DEPRECATED: Keep for backward compatibility during migration
    suggestions?: Suggestion[];
    genrePrediction?: string;
    frequencyData: any[];
    mixReadiness?: MixReadiness;
    phaseCMasteringAnalysis?: PhaseCMasteringAnalysis;
    sessionNarrativeAnalysis?: SessionNarrativeAnalysis;
    perceptualConsequenceAnalysis?: PerceptualConsequenceAnalysis;
    referenceWorldAnalysis?: ReferenceWorldAnalysis;

    /**
     * Source-layer analyses consumed by `eliteMixingAdvisor.analyzeSourceLayer`.
     *
     * These were read off `AnalysisResult` through `as any` casts but were never
     * declared here, and — more importantly — **no producer sets them**. The
     * advisor's source-layer scoring therefore always runs on its defaults
     * rather than on measured intake, guardrail or low-end data.
     *
     * Declared so the contract is visible and the gap is findable. Typed loosely
     * because the producing services' report shapes are not yet settled; tighten
     * these to the concrete report types once something populates them.
     */
    intakeConditioning?: { report?: unknown } & Record<string, unknown>;
    guardrailAnalysis?: Record<string, unknown>;
    lowEndAnalysis?: Record<string, unknown>;
}
export interface ChatMessage { id: string; role: 'user' | 'model'; text: string; timestamp: number; }
export enum AppState { 
    IDLE = 'IDLE', 
    LOADING = 'LOADING', 
    ANALYZING = 'ANALYZING', 
    READY = 'READY', 
    PROCESSING = 'PROCESSING', 
    ERROR = 'ERROR' 
}

export interface ProcessingReport {
    originalMetrics: AudioMetrics;
    newMetrics: AudioMetrics;
    appliedProcessing: string[];
}

export interface GapAnalysis {
    referenceMetrics: AudioMetrics;
    explanation: string;
    eqCorrection?: {
        low: number;
        lowMid: number;
        mid: number;
        highMid: number;
        high: number;
    };
}

export interface MixAnalysis {
    conflicts: string[];
    stemSuggestions: Array<{
        stemId: string;
        suggestedVolumeDb: number;
        suggestedEq: EQSettings;
        reasoning: string;
        isSelected: boolean;
    }>;
    masterSuggestions: string[];
}

export interface RefinementSuggestion {
    summary: string;
    remainingIssues?: string;
    refinementEQ?: {
        low: number;
        lowMid: number;
        mid: number;
        highMid: number;
        high: number;
    };
}

export interface ProjectSession {
    version: string;
    savedAt: number;
    mode: 'SINGLE' | 'MULTI' | 'AI_STUDIO';
    fileName: string | null;
    originalBuffer64: string | null;
    processedBuffer64: string | null;
    analysisResult: AnalysisResult | null;
    appliedSuggestionIds: string[];
    stems: Stem[];
}

export interface VoiceModel {
    id: string;
    name: string;
    trainedAt: number;
    samples: string[];
    apiVoiceId: string;
    persona?: string; // 'smooth-rnb', 'aggressive-rapper', 'pop-diva', 'rock-vocalist', 'indie-crooner', 'country-storyteller', 'edm-vocalist'
}

export interface ExportRequest {
    buffer: AudioBuffer;
    fileName: string;
    format: ExportFormat;
    sampleRate: number;
}

export interface EncoderResult {
    success: boolean;
    blob?: Blob;
    errorMessage?: string;
    /**
     * Advisory note about a successful-but-degraded encode — for example the
     * MP3 encoder being unavailable and the export falling back to WAV.
     *
     * encoderService already set this, but the field was not declared, so the
     * message was dropped and the caller reported an unqualified success: the
     * user was handed a WAV having asked for an MP3, with no indication.
     * Callers must surface it.
     */
    note?: string;
}

export interface EchoMetrics {
    before: {
        tonalBalance: { low: number; lowMid: number; mid: number; highMid: number; high: number; };
        rms: number; 
        peak: number; 
        crestFactor: number; 
        stereoWidth: number; 
    };
    after: {
        tonalBalance: { low: number; lowMid: number; mid: number; highMid: number; high: number; };
        rms: number; 
        peak: number; 
        crestFactor: number; 
        stereoWidth: number; 
    };
    issues: string[];
}
export type EchoReportTool = "EQ" | "Dynamics" | "Stereo" | "Saturation" | "Reverb" | "Limiter" | "Multiband Dynamics" | "Transient Shaper" | "De-Esser" | "Dynamic EQ" | "Color Filter" | "Delay" | "Exciter" | "Compression" | "Imaging" | "Transient";

export interface EchoAction {
    id: string;
    label: string;
    description: string;
    type: EchoReportTool;
    refinementType: "bands" | "parameters";
    bands?: {
        freqHz: number;
        gainDb: number;
        q?: number;
        type?: 'peaking' | 'lowshelf' | 'highshelf';
        enabledByDefault: boolean;
    }[];
    params?: {
        name: string;
        value: number | string;
        unit?: string;
        min?: number;
        max?: number;
        step?: number;
        type?: 'number' | 'boolean' | 'enum' | 'string';
        enumOptions?: string[];
        enabledByDefault: boolean;
    }[];
}

/**
 * UNIFIED PROCESSING ACTION
 *
 * Single format that flows through entire pipeline:
 * Analysis → UI → Application → DSP Processing
 *
 * Replaces the lossy EchoAction → Suggestion → ProcessingConfig conversions
 */
export interface ProcessingAction {
    // Identity
    id: string;
    label: string;
    description: string;

    // Classification
    type: EchoReportTool;
    category: string; // 'EQ', 'Compression', 'Limiter', etc.

    /**
     * How reversible applying this action is.
     *
     * Load-bearing: CompositeActionGuard, eslCapabilityAdapter and
     * guardedAudioProcessingPipeline all branch on `=== 'Fully'` to decide
     * whether an action needs only PARAMETER_ADJUSTMENT or a stronger
     * capability. It was never declared on this interface — one consumer read it
     * through an `as any` cast.
     *
     * Typed as a string rather than a closed union because only 'Fully' carries
     * meaning in the current code and no other value is defined anywhere; a
     * union here would invent a vocabulary.
     *
     * NOTE: no producer sets this field today, so every action currently reads
     * as not-fully-reversible and the guards escalate accordingly. That is
     * fail-safe, but it means the reversible fast path is unreachable until
     * action producers populate it.
     */
    reversibility?: string;

    // UI State
    isSelected: boolean;
    isApplied: boolean;
    isEnabled: boolean;

    // Diagnostic Info
    diagnostic?: {
        metric: string;           // 'LUFS', 'Peak', 'Dynamic Range', etc.
        currentValue: number;
        targetValue: number;
        severity: 'info' | 'warning' | 'critical';
    };

    // Processing Definition (for DSP)
    refinementType: "bands" | "parameters";

    // For EQ-type actions
    bands?: {
        freqHz: number;
        gainDb: number;
        q?: number;
        type?: 'peaking' | 'lowshelf' | 'highshelf';
        enabledByDefault: boolean;
    }[];

    // For compression/dynamics-type actions
    params?: {
        name: string;
        value: number | string;
        unit?: string;
        min?: number;
        max?: number;
        step?: number;
        type?: 'number' | 'boolean' | 'enum' | 'string';
        enumOptions?: string[];
        enabledByDefault: boolean;
    }[];

    // Metrics impact prediction
    impactPrediction?: {
        estimatedLufsChange: number;
        estimatedPeakChange: number;
        estimatedCrestFactorChange: number;
    };
}

export type EchoVerdict = 'release_ready' | 'refinements_available' | 'needs_work';

export interface EchoReport {
    summary: string;
    explanation: string[];
    recommended_actions: EchoAction[];
    confidence: number;
    verdict: EchoVerdict;
    verdictReason: string;
    // Shadow telemetry (advisory only, no DSP authority)
    // quantumScore: 0-100 score from QuantumKernel shadow pass
    // shadowDelta: delta in points, where Δ = quantumScore - classicalScore
    // quantumConfidence: normalized 0-1 confidence for displaying telemetry
    quantumScore?: number;
    shadowDelta?: number;
    quantumConfidence?: number;
    // IntentCore authoritative score (HII) according to confidence gate.
    humanIntentIndex?: number;
    intentCoreActive?: boolean;
    analysisId?: string;
    score?: {
        total: number;
        recordingQuality: number;
        stemQuality: number;
        genreAccuracy: number;
        vocalBeatRelationship: number;
        creativeExcellence: number;
    };
    improvements?: string[];
}

export interface RefinementModalState {
    action: EchoAction;
    isOpen: boolean;
}

export interface RevisionEntry {
  id: string;
  timestamp: number;
  summary: string;
  appliedActions: EchoAction[];
  processingConfig: ProcessingConfig;
  beforeMetrics: AudioMetrics;
  afterMetrics: AudioMetrics;
}

export type RevisionLog = RevisionEntry[];

export interface FeedbackPayload {
  type: "Bug" | "Mix Quality" | "UX / Design" | "Feature Request" | "Other";
  message: string;
  userEmail?: string;
  includeTechnicalDetails: boolean;
  currentTab?: "Single Track" | "Stems" | "AI Studio" | "SFS Video Engine";
  trackName?: string | null;
  echoSummarySnippet?: string;
  aiRecommendationsApplied?: boolean;
  rmsBefore?: number | null;
  rmsAfter?: number | null;
  peakBefore?: number | null;
  peakAfter?: number | null;
  timestampIso: string;
}

export type AsyncStatusSetter = (value: boolean) => void;
export type AsyncErrorSetter = (value: string | null) => void;

export interface EchoSessionSnapshot {
  trackId: string | null;
  trackName: string | null;
  createdAt: string; 
  updatedAt: string; 

  processingConfig: ProcessingConfig | null;
  lastEchoReport: EchoReport | null;
  lastAnalysisMetrics?: EchoMetrics | null;
  originalMetrics?: AudioMetrics | null; 
  originalBuffer64?: string | null; 
  processedBuffer64?: string | null; 

  isAbComparing: boolean;
  lastPlayheadSeconds: number;

  revisionCount?: number;
  notes?: string; 
  revisionLog?: RevisionLog; 
  appliedSuggestionIds?: string[]; 
  analysisResult?: AnalysisResult | null; 
}

export interface TestChecklistState {
  aiRecsRun: boolean;
  echoReportRun: boolean;
  echoActionApplied: boolean;
  commitAndExportDone: boolean;
  promptToMixRun: boolean; 
  aiStudioVisited: boolean; 
  lastUpdatedAt: string; 
}

export interface DebugLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  category: string;
  message: string;
}

export interface ProcessingPreset {
  id: string;
  name: string;
  description: string;
  genre?: string;
  createdAt: number;
  config: ProcessingConfig;
  thumbnail?: string;
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  // 'eq_change' is emitted by App.tsx for debounced EQ history entries. It was
  // missing from this union, so those undo/redo entries were recorded with an
  // action the type system did not admit. No consumer switches exhaustively on
  // this field; it is a label.
  action: 'upload' | 'process' | 'commit' | 'echo_action' | 'preset_apply' | 'manual_adjust' | 'eq_change';
  description: string;
  config: ProcessingConfig;
  metrics: AudioMetrics;
  bufferSnapshot?: string;
}

export interface ReferenceTrack {
  id: string;
  name: string;
  buffer: AudioBuffer;
  metrics: AudioMetrics;
  signature: any;
}

export type MidSideMode = 'stereo' | 'mid' | 'side' | 'mid-side';

export interface BatchProcessingJob {
  id: string;
  files: File[];
  config: ProcessingConfig;
  status: 'pending' | 'processing' | 'completed' | 'error';
  progress: number;
  results: Array<{
    filename: string;
    success: boolean;
    outputBlob?: Blob;
    error?: string;
  }>;
}

export interface CohesionTrackReport {
  id: string;
  trackName: string;
  lufs: number;
  tonalCentroid: [number, number, number];
  harmonicWeight: number;
  stereoWidth: number;
  transientDensity: number;
  humanIntentIndex?: number;
}

export interface AlbumCohesionProfile {
  id: string;
  name: string;
  targetLoudness: number;      // Average LUFS across selected tracks
  tonalCentroid: [number, number, number]; // Low, Mid, High
  harmonicWeight: number;      // Target saturation baseline
  stereoAnchor: number;        // Width anchor
  transientTarget: number;     // Punch anchor
  tracks: string[];            // Track IDs in this batch
}

export interface BatchState {
  isBatching: boolean;
  profile: AlbumCohesionProfile | null;
  progress: Record<string, 'queued' | 'analyzing' | 'applying' | 'done' | 'failed'>;
}

export interface GenerateEchoReportCardOptions {
  trackName: string;
  report?: EchoReport;
  // NEW: Import GenreProfile type from its definition file
  genreProfile?: GenreProfile | null;
  beforeMetrics?: AudioMetrics;
  afterMetrics?: AudioMetrics;
  // Fallback options
  lufs?: number;
  dynamicRange?: number;
  stereoWidth?: number;
  verdict?: string;
  genre?: string;
  improvementPercent?: number;
  processedConfig?: ProcessingConfig; // Add processed config to options
}

// Suno AI Integration Types
export interface SunoGenerationRequest {
  prompt: string;
  lyrics?: string;
  style: string; // 'hip-hop', 'r&b', 'pop', 'electronic', 'rock', 'indie', 'country'
  voiceModelId?: string;
  instrumental?: boolean;
  duration?: number;
  styleTags?: string; // Free-form style description
  weirdness?: number; // 0-100% experimental texture
  styleInfluence?: number; // 0-100% adherence to style description
  referenceAudioUrl?: string;
  voiceSampleUrl?: string;
  coverMode?: 'reference' | 'cover' | 'remix';
}

export interface SunoGenerationResponse {
  songId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  audioUrl?: string;
  estimatedTime?: number;
  error?: string;
}

export interface GeneratedSong {
  id: string;
  name: string;
  coverArtUrl?: string;
  coverArtPath?: string;
  sourceSongPath?: string;
  sourceSongUrl?: string;
  buffer: AudioBuffer;
  stems: {
    vocals: AudioBuffer;
    instrumental: AudioBuffer;
  };
  metadata: {
    prompt: string;
    style: string;
    voiceModelId: string;
    generatedAt: number;
  };
}

export interface RateLimitState {
  date: string; // YYYY-MM-DD format
  count: number;
  limit: number;
}

export interface GenerationCache {
  hash: string;
  songId: string;
  createdAt: number;
  ttl: number; // Time-to-live in milliseconds
}

// ============================================================================
// PHASE 3: LLM REASONING TYPES
// ============================================================================

export interface LLMReasoningInput {
  // Listening Pass data (read-only, no modification)
  listeningPass: {
    version: string;
    analysis_confidence: number;
    tokens: any[]; // Array of Token objects
    priority_summary: {
      highest_stage_triggered: number;
      dominant_tokens: string[];
      recommended_focus: string | null;
      conflicts: string[];
    };
  };

  // Mode selection (Friendly Mode only in Phase 3)
  mode: 'friendly';

  // Optional context (reserved for Phase 4+)
  userContext?: {
    genre?: string;
    bpm?: number;
  };
}

export interface LLMGuidanceOutput {
  // Primary output: Human-readable guidance text
  guidance_text: string;

  // Metadata for logging/debugging
  processing: {
    tokens_read: number;
    confidence_level: number;
    mode: string;
    dominant_token: string | null;
  };
}

// --- Source Awareness Types ---

export type MicProfile = 'SM7B' | 'U87' | 'C214' | 'iPhone' | 'Unknown';
export type RoomProfile = 'Treated' | 'Closet' | 'Bedroom' | 'Hall' | 'Unknown';
export type DominantInstrument = '808' | 'Synth' | 'LiveDrums' | 'Guitar' | 'Piano' | 'Vocal' | 'Unknown';

export interface SourceProfile {
  micType: MicProfile;
  roomType: RoomProfile;
  primaryInstrumentation: DominantInstrument[];
  detectedAnomalies: string[];
}

// --- Engineering Council Types ---

export type SpecialistRole = 'Mix' | 'Mastering' | 'Recording' | 'Producer' | 'Listener';

export interface SpecialistVerdict {
  role: SpecialistRole;
  confidence: number;
  evidence: string;
  recommendation: string;
  agreeWithConsensus: boolean;
  riskIfIgnored: string;
}

export interface CouncilVerdict {
  consensusReached: boolean;
  verdicts: SpecialistVerdict[];
  primaryRecommendation: string;
  reason: string;
  engineeringIndex: EngineeringIndex;
}

export interface EngineeringIndex {
  recordingQuality: number;
  vocalIntelligibility: number;
  translation: number;
  stereoIntegrity: number;
  dynamics: number;
  lowEndControl: number;
  masterReadiness: number;
}
