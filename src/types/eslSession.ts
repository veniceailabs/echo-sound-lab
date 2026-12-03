import type { AIApprovalProposal } from './eslAgents';
import type { ProjectSessionMemory } from './eslMemory';

export interface TimelineMarker {
  id: string;
  positionSamples: number;
  label: string;
  color?: string;
}

export interface AutomationPoint {
  positionSamples: number;
  value: number; // 0.0 to 1.0 (normalized)
  curve: 'linear' | 'exponential' | 'logarithmic' | 'step';
}

export interface AutomationLane {
  id: string;
  parameterId: string; // e.g. "volume", "pan", "plugin-123-cutoff"
  points: AutomationPoint[];
}

export interface AudioClip {
  id: string;
  name: string;
  startSample: number;
  durationSamples: number;
  sourceFilePath: string; // Relative to .esl/Audio/
  offsetSamples: number;
  fadeInSamples?: number;
  fadeOutSamples?: number;
  gainDb: number;
  muted: boolean;
  color?: string;
}

export interface TimelineRegion {
  id: string;
  name: string;
  startSample: number;
  durationSamples: number;
  clips: AudioClip[]; // A region can contain multiple crossfaded clips
  muted: boolean;
  locked: boolean;
  analysisStatus?: 'pending' | 'clean' | 'warning' | 'fail';
  latestAnalysisPath?: string;
}

export interface TrackLane {
  id: string;
  name: string;
  regions: TimelineRegion[];
  muted: boolean;
  soloed: boolean;
}

/**
 * A processor instantiated in a session.
 *
 * CAPABILITY BOUNDARY: 'native' and 'au' only. VST3 is catalogued but not
 * hosted -- see Vst3CatalogueEntry and native/VST3_EVALUATION.md. Allowing
 * 'vst3' here would let a session be saved referencing a processor that can
 * never be reconstructed.
 */
export interface PluginNodeState {
  id: string;
  pluginId: string;
  type: 'native' | 'au';
  state: string; // Base64 chunk or JSON
  bypassed: boolean;
  order: number;
}

/**
 * A VST3 plugin that has been FOUND, not hosted.
 *
 * Deliberately a separate type from PluginNodeState, and deliberately without
 * any processing member. Discovery tells the operator what they own and
 * whether an Audio Unit counterpart exists; it does not make the plugin
 * usable, and no code path turns one of these into a processing node.
 */
export interface Vst3CatalogueEntry {
  format: 'VST3';
  path: string;
  name: string;
  bundleIdentifier: string | null;
  version: string | null;
  vendor: string | null;
  architectures: string[];
  architectureCompatible: boolean | null;
  /** Always false. VST3 hosting is deferred; see hostingBlocked. */
  hosted: false;
  /** Why it cannot be hosted, carried on every entry. */
  hostingBlocked: string;
  /** An Audio Unit of the same product, if one is installed. Heuristic. */
  audioUnitCounterpart?: string | null;
}

export interface SessionTrack {
  id: string;
  name: string;
  type: 'audio' | 'instrument' | 'aux' | 'master';
  lanes: TrackLane[]; // For comping/takes
  automation: AutomationLane[];
  plugins: PluginNodeState[];
  volumeDb: number;
  pan: number;
  muted: boolean;
  soloed: boolean;
  color?: string;
  sends: { targetTrackId: string; amountDb: number }[];
}

export interface CreativeContract {
  genre: string;
  emotion: string;
  references: string[];
  priority: string;
  nonNegotiables: string[];
  optimizationGoal: string;
}

export interface SessionMetadata {
  /**
   * Stable identity for this project.
   *
   * Optional because existing sessions on disk predate it and would otherwise
   * fail to load. New sessions should always set it: `collaborationService`
   * keys on `projectId`, and the orchestrator's event bus needs to say which
   * project a cycle completed for. Until every write path populates it,
   * consumers must handle it being absent rather than assume identity.
   */
  id?: string;
  artist: string;
  songName: string;
  bpm: number;
  keySignature: string;
  timeSignature: [number, number];
  sampleRate: number;
  createdAt: string;
  updatedAt: string;
  contract?: CreativeContract;
  latestProducerAnalysisPath?: string;
  lastOpenedInStudioId?: string;
}



export interface ESLProject {
  version: string; // "2.0.0"
  metadata: SessionMetadata;
  tracks: SessionTrack[];
  markers: TimelineMarker[];
  approvalQueue?: AIApprovalProposal[];
  sessionMemory?: ProjectSessionMemory;
}
