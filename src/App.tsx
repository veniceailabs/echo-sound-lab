import {PackShared,type Confirmation} from './components/packEntry/PackShared';
import {PackSharedProvider,type Section as PackSharedSection} from './components/packEntry/PackSharedContext';
import { PackEntry,PackShell } from './components/packEntry/PackEntry';
import type {MakeSessionGuard} from './components/packEntry/PackMake';
import { PackWorkspaceFlow } from './components/packEntry/PackWorkspaces';
import { PackMasterReady } from './components/packEntry/PackMaster';
import { PackPro } from './components/packEntry/PackPro';
import type { OfflineRenderResult } from './services/OfflineRenderService';
import type { PackRoleFile } from './components/packEntry/PackAudio';
import React, { Suspense, startTransition, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence } from 'framer-motion';
import { AppState, AudioMetrics, ProcessingConfig, Suggestion, EchoReport, RevisionEntry, ReferenceTrack, MixSignature, GeneratedSong, Stem, EQSettings, DynamicEQConfig, EngineMode, ProcessingAction, SSCScan, PreservationMode, CohesionTrackReport, BatchState } from './types';
import { audioEngine } from './services/audioEngine';
import { audioPerceptionLayer } from './services/audioPerceptionLayer';
import { mixAnalysisService } from './services/mixAnalysis';
import { listeningPassService } from './services/listeningPassService';
import { reasonAboutListeningPass } from './services/geminiService';
import { calculateLoudnessRange } from './services/dsp/analysisUtils';
import { generateStressStem } from './services/debug/stressTestEngine';
import { CohesionEngine, deriveCohesionTrackReportFromMetrics } from './services/cohesionEngine';
import { batchMasterService } from './services/batchMasterService';
import { analyzeAlbumAuthority } from './services/finishing/albumAuthorityEngine';
import { analyzeReferenceDelta } from './services/finishing/referenceDeltaEngine';
import { analyzeSessionFinishAuthority } from './services/finishing/sessionFinishAuthority';
import { analyzeFinishLoop } from './services/finishing/finishLoopEngine';
import { encoderService } from './services/encoderService';
import { downloadAudioWithManifest } from './services/audioExportService';
import { cloneBufferWithGain, LOUDNESS_VARIANT_SPECS, resolveVariantFilename } from './services/exportVariantService';

// NEW: Refactored pipeline
import { AudioSessionProvider, useAudioSession } from './context/AudioSessionContext';
import { audioProcessingPipeline } from './services/audioProcessingPipeline';
import { qualityAssurance, QualityVerdictInfo } from './services/qualityAssurance';
import { FEATURE_FLAGS } from './config/featureFlags';
import { isPremiumStackEnabled } from './config/integrationFlags';
import { SAFE_TEST_CONFIG } from './services/testConfig';
import { actionsToConfig } from './services/processingActionUtils';
import { loadFullStudioSuite, FullStudioStatus } from './services/fullStudioSuite';
import Visualizer from './components/Visualizer';
const MultiStemWorkspace = React.lazy(() => import('./components/MultiStemWorkspace'));
const AIStudio = React.lazy(() => import('./components/AIStudio'));
const PackApproval = React.lazy(() => import('./components/CapabilityACCModal'));
const PackVoice = React.lazy(() => import('./components/packEntry/PackVoice'));
const PackRecovery = React.lazy(() => import('./components/packEntry/PackRecovery').then(module=>({default:module.PackRecovery})));
const MakeVideo = React.lazy(() => import('./components/MakeVideo'));
import { FeedbackButton } from './components/SharedComponents';
import { storageService } from './services/storageService';
import { runSafeAsync } from './utils/safeAsync';
import { saveEQSettings, saveDynamicEQSettings } from './utils/eqPersistence';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useTranslation } from 'react-i18next';

// NEW: Import enhanced features
import { PhaseCorrelationMeter, StereoFieldMeter, LUFSMeter } from './components/AdvancedMeters';
import { historyManager } from './services/historyManager';
import { sessionManager, SessionState, SessionImportContext } from './services/sessionManager';
import { useStudioEngine } from './context/StudioEngineProvider';
import { DiagnosticsOverlay, useDiagnosticsToggle } from './components/DiagnosticsOverlay';
import { SSCOverlay } from './components/SSCOverlay';
import { ProcessingOverlay } from './components/ProcessingOverlay';
import { FloatingControls } from './components/FloatingControls';
import { HistoryEntry } from './types';
import { useViewport } from './context/ViewportContext';
import { debugTelemetryService } from './services/debugTelemetryService';
import { useAudioContextState } from './hooks/useAudioContextState';
import { AudioResumeGuard } from './components/AudioResumeGuard';
import StudioCoachmarkTour from './components/StudioCoachmarkTour';
// V.E.N.U.M. - Viral Emergent Network Utility Matrix
import { generateEchoReportCard, ShareableCard, GenerateEchoReportCardOptions } from './services/venumEngine';

// Notification System
import { NotificationManager, NotificationType } from './components/Notification';
import { EvidenceDashboard } from './components/academy/EvidenceDashboard';
import appLogo from './assets/logo.png';
import { motion } from 'framer-motion';

// Capability System - Phase 2.2.4 React Integration
import { CapabilityProvider } from './hooks';
import type { AccRequiredEventDetail } from './hooks/CapabilityProvider';
import { CapabilityAuthority, type ProcessIdentity } from './services/CapabilityAuthority';
import { DEFAULT_ACC_POLICY_TEMPLATE, type AccPolicyTemplateName } from './services/capabilities';
import { createCreativeMixingPreset } from './services/capabilityPresets';
import type { ConfirmationToken } from './services/capabilityAccBridge';

import { APLProposal } from './echo-sound-lab/apl/proposal-engine';
import { generateMockProposals } from './utils/mockAPLProposals';
import type { TimelineActionRequest } from './components/TimelineWorkspace';
import SessionShell from './shells/SessionShell';
import ExportShell from './shells/ExportShell';
import FirstSongReadyScreen from './components/FirstSongReadyScreen';
import { abVariantService } from './services/abVariantService';
import { classifySessionFiles, isLikelyStemBundle } from './services/sessionImportService';
const TimelineShell = React.lazy(() => import('./shells/TimelineShell'));
const OrchestrationShell = React.lazy(() => import('./shells/OrchestrationShell'));

type ImportedSessionSummary = {
  fileName: string;
  sourceLabel: string;
  canRestoreAudioLess: boolean;
  engineSummary: SessionImportContext['engineSummary'];
};

const buildImportedSessionSummary = (session: SessionState | null): ImportedSessionSummary | null => {
  if (!session?.importContext) return null;
  return {
    fileName: session.fileName ?? 'Untitled session',
    sourceLabel: session.importContext.sourceLabel,
    canRestoreAudioLess: session.importContext.canRestoreAudioLess,
    engineSummary: session.importContext.engineSummary,
  };
};

type ImportedStemBundleSummary = {
  rootName: string;
  sourceApp: string;
  audioFileCount: number;
  beatCount: number;
  vocalCount: number;
  referenceCount: number;
  warnings: string[];
};

// Phase 4: ExecutionService (Main Process Integration)
// ExecutionBridge is called directly from ProposalCard
// ExecutionService is a singleton on the main process
import { ExecutionPayload } from './types/execution-contract';
import { executionSessionService } from './services/executionSessionService';
import { signExecutionPayload } from './services/executionSigning';
import { deterministicId } from './services/deterministicJson';
import { ReplayState, runDeterministicReplay } from './services/deterministicReplayService';
import { provenanceLedger } from './services/ProvenanceLedger';
import { TimelineHydrationMetrics } from './services/timelineReplayCache';
import type { AudioBufferLike } from './services/AudioPlaybackEngine';
import { buildServiceTemplateProposals, listServiceTemplates } from './services/ServiceTemplates';
import {
  BranchEntity,
  DeterministicBranchRegistry,
  MergeStrategy,
} from './services/timelineBranchingService';

// Day 3: APL Real Analysis (replaces mock proposals)
import { aplAnalysisService } from './services/APLAnalysisService';

// Sprint 4A: MIDI Export
import { NoteTranscriptionService } from './modules/master-class/engine/NoteTranscriptionService';
// Sprint 4B: Session Share
import { generateShareURL, copyToClipboard, loadShareFromCurrentURL } from './services/sessionShareService';

// ===== GHOST SYSTEM (Self-Demonstrating Mode) =====
import { VirtualCursor } from './components/demo';
import { HIP_HOP_MASTER_SCENARIO, POP_MASTER_SCENARIO, QUICK_TOUR_SCENARIO } from './services/demo/HipHopMasterScenario';

// ===== PHASE 5: ADVERSARIAL HARDENING =====
import { DailyProving } from './action-authority/compliance/DailyProving';
import { GhostUser } from './services/demo/GhostUser';
import { MerkleAuditLog } from './action-authority/audit/MerkleAuditLog';
import { measureMeterReading } from './services/meterReadingClient';
import type { MeterReading } from './services/meterReading';

const formatMeter = (value: number | undefined | null): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '--';

// ===== PHASE 3: HYBRID BRIDGE =====
const VirtualEngineerLog = React.lazy(() => import('./components/studio/VirtualEngineerLog').then(m => ({ default: m.VirtualEngineerLog })));
// Rendered by the boot overlay below but never imported, so entering the booting
// state threw ReferenceError: MachineBootSequence is not defined.
const MachineBootSequence = React.lazy(() => import('./components/studio/MachineBootSequence').then(m => ({ default: m.MachineBootSequence })));
const ChatInterface = React.lazy(() => import('./components/ChatInterface'));
const ProcessingPanel = React.lazy(() => import('./components/ProcessingPanel').then((module) => ({ default: module.ProcessingPanel })));
const AlbumModeRoute = React.lazy(() => import('./components/album/AlbumModeRoute').then((module) => ({ default: module.AlbumModeRoute })));
const PackAlbum = React.lazy(() => import('./components/packEntry/PackAlbum').then(module=>({default:module.PackAlbum})));
const CreatorMode = React.lazy(() => import('./components/CreatorMode').then((module) => ({ default: module.CreatorMode })));
const AnalysisPanel = React.lazy(() => import('./components/AnalysisPanel'));
const EchoReportPanel = React.lazy(() => import('./components/EchoReportPanel').then((module) => ({ default: module.EchoReportPanel })));
const ListeningPassCard = React.lazy(() => import('./components/ListeningPassCard').then((module) => ({ default: module.ListeningPassCard })));
const SettingsPanel = React.lazy(() => import('./components/SettingsPanel'));
const EnhancedControlPanel = React.lazy(() => import('./components/EnhancedControlPanel').then((module) => ({ default: module.EnhancedControlPanel })));
const HistoryTimeline = React.lazy(() => import('./components/HistoryTimeline').then((module) => ({ default: module.HistoryTimeline })));
// The guided demo tour drives the page by old element ids that the current layout no longer has, so its button stays hidden until the tour is rebuilt.
const DEMO_TOUR_READY = false;
const DemoDashboard = React.lazy(() => import('./components/demo').then((module) => ({ default: module.DemoDashboard })));
const BridgeTest = React.lazy(() => import('./components/BridgeTest').then((module) => ({ default: module.BridgeTest })));
const EngineerStylePanel = React.lazy(() => import('./components/EngineerStylePanel'));
const GrammyMasterPanel = React.lazy(() => import('./components/GrammyMasterPanel').then((module) => ({ default: module.GrammyMasterPanel })));
const PlatformExportPanel = React.lazy(() => import('./components/PlatformExportPanel').then((module) => ({ default: module.PlatformExportPanel })));
const MixIntelligenceReport = React.lazy(() => import('./components/MixIntelligenceReport').then((module) => ({ default: module.MixIntelligenceReport })));
const ReferenceComparePanel = React.lazy(() => import('./components/ReferenceComparePanel').then((module) => ({ default: module.ReferenceComparePanel })));
const VocalChainControlsPanel = React.lazy(() => import('./components/VocalChainControlsPanel').then((module) => ({ default: module.VocalChainControlsPanel })));
const BeatCreationPanel = React.lazy(() => import('./components/BeatCreationPanel').then((module) => ({ default: module.BeatCreationPanel })));
const DrumMachinePanel = React.lazy(() => import('./components/DrumMachinePanel').then((module) => ({ default: module.DrumMachinePanel })));
const CollaborationPanel = React.lazy(() => import('./components/CollaborationPanel').then((module) => ({ default: module.CollaborationPanel })));
const MasteringCertificate = React.lazy(() => import('./components/MasteringCertificate').then((module) => ({ default: module.MasteringCertificate })));
const MixCombinerPanel = React.lazy(() => import('./components/MixCombinerPanel').then((module) => ({ default: module.MixCombinerPanel })));
const IndustryBenchmarkPanel = React.lazy(() => import('./components/IndustryBenchmarkPanel').then((module) => ({ default: module.IndustryBenchmarkPanel })));

declare var process: { env: Record<string, string | undefined> };
declare global {
  interface Window {
    runESLDiagnostic?: () => Promise<void>;
  }
}

const ENGINE_MODE_KEY = 'echo.engineMode.v1';
const FRIENDLY_TOUR_COMPLETED_KEY = 'echo.friendlyTourCompleted.v2';
const FRIENDLY_TOUR_SESSION_DISMISSED_KEY = 'echo.friendlyTourDismissed.session.v1';
const LAST_MODE_KEY = 'echo.lastMode.v1';
type WorkspaceMode = 'SINGLE' | 'MULTI' | 'AI_STUDIO' | 'VIDEO' | 'CREATOR';
const WORKSPACE_MODES: readonly WorkspaceMode[] = ['CREATOR', 'SINGLE', 'MULTI', 'AI_STUDIO', 'VIDEO'];

/** New visitors start on Make a Song; anyone who has been here before comes back to the tab they last used. */
const readInitialMode = (): WorkspaceMode => {
  try {
    const stored = localStorage.getItem(LAST_MODE_KEY);
    if (stored && (WORKSPACE_MODES as readonly string[]).includes(stored)) return stored as WorkspaceMode;
  } catch {
    // storage blocked (private window): start on Make a Song
  }
  return 'CREATOR';
};
const ACC_POLICY_TEMPLATE_KEY = 'echo.accPolicyTemplate.v1';
const MODE_LABELS: Record<'SINGLE' | 'MULTI' | 'AI_STUDIO' | 'VIDEO' | 'CREATOR', string> = {
  SINGLE: 'Master a Song',
  MULTI: 'Mix a Song',
  AI_STUDIO: 'AI Voice',
  VIDEO: 'Make a Video',
  CREATOR: 'Make a Song',
};
const TIMELINE_SNAPSHOT_INTERVAL = 50;
const DEFAULT_TIMELINE_REGION_SOURCE_ID = 'uploaded-audio';
const shellFallback = (
  <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] p-4 text-xs uppercase tracking-[0.18em] text-slate-500">
    Loading shell…
  </div>
);
const studioEngineFallback = (
  <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] p-5">
    <p className="text-[10px] uppercase tracking-[0.22em] text-orange-300">Studio Engine</p>
    <h3 className="mt-2 text-lg font-semibold text-slate-100">Initializing Studio Engine…</h3>
    <p className="mt-2 text-sm text-slate-400">
      Timeline transport, AI orchestration, and cryptographic export are loading in the background.
    </p>
  </div>
);

const INITIAL_TIMELINE_STATE: ReplayState = {
  sessionId: 'timeline-session-main',
  workspaceId: 'timeline-workspace-main',
  tracks: [
    {
      trackId: 'track-main',
      trackName: 'Main',
      kind: 'audio',
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      limiterThresholdDb: null,
      normalizedTargetLUFS: null,
      dcRemovalHz: null,
      appliedProposalIds: [],
      trackStateHash: '',
    },
  ],
  regions: [
    {
      regionId: 'region-main-1',
      trackId: 'track-main',
      sourceId: 'uploaded-audio',
      startTimeSec: 0,
      offsetSec: 0,
      durationSec: 8,
      gainDb: 0,
    },
  ],
  automation: [],
  metadata: {
    sampleRate: 44100,
    channelCount: 2,
  },
};

function roundTimelineNumber(value: number, precision = 6): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(precision));
}

function createTimelineStateFromAudioBuffer(buffer: AudioBufferLike): ReplayState {
  const durationSec = Math.max(0.001, roundTimelineNumber(buffer.duration || 0, 6));
  const sampleRate = Number.isFinite(buffer.sampleRate) && (buffer.sampleRate as number) > 0
    ? Math.round(buffer.sampleRate as number)
    : INITIAL_TIMELINE_STATE.metadata.sampleRate;
  const channelCount = Number.isFinite(buffer.numberOfChannels) && (buffer.numberOfChannels as number) > 0
    ? Math.round(buffer.numberOfChannels as number)
    : INITIAL_TIMELINE_STATE.metadata.channelCount;
  const now = Date.now();

  return {
    ...INITIAL_TIMELINE_STATE,
    sessionId: `timeline-session-${now}`,
    workspaceId: `timeline-workspace-${now}`,
    tracks: INITIAL_TIMELINE_STATE.tracks.map((track) => ({
      ...track,
      appliedProposalIds: [],
      trackStateHash: '',
    })),
    regions: INITIAL_TIMELINE_STATE.regions.map((region, index) => ({
      ...region,
      regionId: index === 0 ? 'region-main-1' : region.regionId,
      sourceId: DEFAULT_TIMELINE_REGION_SOURCE_ID,
      startTimeSec: 0,
      offsetSec: 0,
      durationSec,
      gainDb: 0,
    })),
    automation: [],
    metadata: {
      sampleRate,
      channelCount,
    },
  };
}

// Initialize Capability Authority (Phase 2.2.4)
const processIdentity: ProcessIdentity = {
  appId: 'com.echo-sound-lab.app',
  pid: typeof window !== 'undefined' ? Math.random() * 1000000 : 0,
  launchTimestamp: Date.now()
};

const capabilityAuthority = new CapabilityAuthority(
  'session-' + Date.now(),
  () => Date.now(),
  processIdentity
);

interface AppProps {
  onNavigate?: (route: 'app' | 'pricing' | 'landing') => void;
}

const App: React.FC<AppProps> = ({ onNavigate }) => {
  const { t } = useTranslation();
  const studioEngine = useStudioEngine();
  const studioServices = studioEngine.services;
  const audioPlaybackEngine = studioServices?.audioPlaybackEngine ?? null;
  const assetRegistry = studioServices?.assetRegistry ?? null;
  const aiAgentService = studioServices?.aiAgentService ?? null;
  const offlineRenderService = studioServices?.offlineRenderService ?? null;
  const executionService = studioServices?.executionService ?? null;
  const ExecutionBridge = studioServices?.ExecutionBridge ?? null;
  const defaultEqSettings: EQSettings = [
    { frequency: 60, gain: 0, type: 'lowshelf' },      // Sub bass
    { frequency: 250, gain: 0, type: 'peaking' },      // Low-mid
    { frequency: 1000, gain: 0, type: 'peaking' },     // Midrange
    { frequency: 4000, gain: 0, type: 'peaking' },     // Upper-mid
    { frequency: 8000, gain: 0, type: 'peaking' },     // Presence
    { frequency: 12000, gain: 0, type: 'highshelf' },  // Brilliance
  ];
  const defaultDynamicEq: DynamicEQConfig = [
    { id: 'dyn-eq-1', frequency: 200, gain: 0, q: 1, threshold: -20, attack: 0.01, release: 0.1, type: 'peaking', mode: 'compress', enabled: false },
    { id: 'dyn-eq-2', frequency: 800, gain: 0, q: 1, threshold: -20, attack: 0.01, release: 0.1, type: 'peaking', mode: 'compress', enabled: false },
    { id: 'dyn-eq-3', frequency: 4000, gain: 0, q: 1, threshold: -20, attack: 0.01, release: 0.1, type: 'peaking', mode: 'compress', enabled: false },
    { id: 'dyn-eq-4', frequency: 10000, gain: 0, q: 1, threshold: -20, attack: 0.01, release: 0.1, type: 'peaking', mode: 'compress', enabled: false }
  ];
  // Core state
  const [appState, setAppState] = useState<AppState>(AppState.IDLE);
  const [isBooting, setIsBooting] = useState(false);
  const [activeMode, setActiveMode] = useState<WorkspaceMode>(readInitialMode);
  // Normal entry uses the redesigned studio. Keep existing share links and an explicit legacy escape hatch.
  const [showPackEntry, setShowPackEntry] = useState(() =>
    typeof window !== 'undefined' && !window.location.hash.startsWith('#share=')
    && new URLSearchParams(window.location.search).get('studio') !== 'legacy'
  );
  const packVoiceGuard = useRef({locked:false,unsaved:false});
  const handlePackVoiceGuard = useCallback((state:{locked:boolean;unsaved:boolean})=>{packVoiceGuard.current=state;},[]);
  const packVideoGuard = useRef(false);
  const handlePackVideoGuard = useCallback((rendering:boolean)=>{packVideoGuard.current=rendering;},[]);
  const [packSharedSection,setPackSharedSection]=useState<PackSharedSection|null>(null);
  const [packConfirm,setPackConfirm]=useState<Confirmation|null>(null);
  const [packMode, setPackMode] = useState<'SINGLE' | 'MULTI' | 'CREATOR' | 'AI_STUDIO' | 'VIDEO' | null>(null);
  const packMakeGuard=useRef<MakeSessionGuard>({locked:false,hasTakes:false});
  const [packPro,setPackPro]=useState(false);
  const [packFiles, setPackFiles] = useState<File[]>([]);
  const [packMixStems, setPackMixStems] = useState<Stem[]>([]);
  const [packMixRevision, setPackMixRevision] = useState(0);
  const [packCompareOriginal, setPackCompareOriginal] = useState(true);
  const [packRender, setPackRender] = useState<{source:AudioBuffer; result:AudioBuffer; artifact:OfflineRenderResult; recipeId:string}|null>(null);
  const [packRecipe, setPackRecipe] = useState<{serial:number; workspaceId:string; id:string}|null>(null);
  const [packWorking, setPackWorking] = useState(false);
  const [packError, setPackError] = useState<string|null>(null);
  const packRecipeSerial = useRef(0);
  const packStartedRecipe = useRef(0);
  const packRecipeId = useRef<string|null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(LAST_MODE_KEY, activeMode);
    } catch {
      // storage blocked: the mode just isn't remembered
    }
  }, [activeMode]);
  const [workspaceNonce, setWorkspaceNonce] = useState<Record<'SINGLE' | 'MULTI' | 'AI_STUDIO' | 'VIDEO', number>>({
    SINGLE: 0,
    MULTI: 0,
    AI_STUDIO: 0,
    VIDEO: 0,
  });
  const { isPhone, isTablet } = useViewport();
  const [engineMode, setEngineMode] = useState<EngineMode>(() => {
    try {
      const stored = localStorage.getItem(ENGINE_MODE_KEY);
      if (stored === 'FRIENDLY' || stored === 'ADVANCED') {
        return stored;
      }
    } catch (e) {
      console.warn('[App] Failed to read engine mode from localStorage', e);
    }
    return 'FRIENDLY';
  }); // Stage Architecture: FRIENDLY or ADVANCED
  const [accPolicyTemplate, setAccPolicyTemplate] = useState<AccPolicyTemplateName>(() => {
    try {
      const stored = localStorage.getItem(ACC_POLICY_TEMPLATE_KEY);
      if (stored === 'FULL_AUTONOMY' || stored === 'CO_PILOT' || stored === 'STRICT_REVIEW') {
        return stored;
      }
    } catch (e) {
      console.warn('[App] Failed to read ACC template from localStorage', e);
    }
    return DEFAULT_ACC_POLICY_TEMPLATE;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [playIntent, setPlayIntent] = useState(false);
  const [currentPlayheadSeconds, setCurrentPlayheadSeconds] = useState(0);
  const cornerUiOffsetPx = (isPhone || isTablet) && appState === AppState.READY && activeMode === 'SINGLE' ? 92 : 0;
  const audioContextState = useAudioContextState(typeof window !== 'undefined' ? audioEngine.getAudioContext() : null);

  // Audio analysis state
  const [originalMetrics, setOriginalMetrics] = useState<AudioMetrics | null>(null);
  const [processedMetrics, setProcessedMetrics] = useState<AudioMetrics | null>(null);
  const [meterReadout, setMeterReadout] = useState<{ original: MeterReading | null; mastered: MeterReading | null; measuringMastered: boolean }>({ original: null, mastered: null, measuringMastered: false });
  const meterFileTokenRef = useRef(0); // bumps per loaded file, so a late reading never lands on the next song
  const masteredMeterTokenRef = useRef(0); // bumps per mastered render, so only the newest master is shown
  const presetGainBaselineRef = useRef<{ source: AudioBuffer | null; trackId: string; gainDb: number } | null>(null);
  const masteredPreviewBufferRef = useRef<AudioBuffer | null>(null); // the last one-tap preset render
  const historyRestoreRef = useRef<(entry: HistoryEntry) => void>(() => {}); // set once handleHistoryRestore exists
  const [analysisResult, setAnalysisResult] = useState<any>(null);
  const [currentFileName, setCurrentFileName] = useState<string>('');

  // Reference track state
  const [referenceTrack, setReferenceTrack] = useState<ReferenceTrack | null>(null);
  const [referenceSignature, setReferenceSignature] = useState<MixSignature | null>(null);
  const [isLoadingReference, setIsLoadingReference] = useState(false);
  const [currentSignature, setCurrentSignature] = useState<MixSignature | null>(null);

  // AI Recommendations state
  const [appliedSuggestionIds, setAppliedSuggestionIds] = useState<string[]>([]);
  const [applySuggestionsError, setApplySuggestionsError] = useState<string | null>(null);

  // Echo Report state
  const [echoReport, setEchoReport] = useState<EchoReport | null>(null);
  const [echoReportStatus, setEchoReportStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [shadowTelemetry, setShadowTelemetry] = useState<{
    analysisRunId: number;
    classicalScore?: number;
    quantumScore?: number;
    shadowDelta?: number;
    quantumConfidence?: number;
    humanIntentIndex?: number;
    intentCoreActive?: boolean;
  } | null>(null);
  const [preservationMode, setPreservationMode] = useState<PreservationMode>('balanced');
  const [addNextUploadToAlbum, setAddNextUploadToAlbum] = useState(false);
  const [albumFiles, setAlbumFiles] = useState<File[] | null>(null);
  const [cohesionTracks, setCohesionTracks] = useState<CohesionTrackReport[]>([]);
  const [batchState, setBatchState] = useState<BatchState>(() => batchMasterService.createInitialState(null));
  const [latestEngineVerdict, setLatestEngineVerdict] = useState<'accept' | 'warn' | 'block' | null>(null);
  const [latestEngineVerdictReason, setLatestEngineVerdictReason] = useState<string | null>(null);
  const [latestEngineVerdictRunId, setLatestEngineVerdictRunId] = useState<number | null>(null);
  const analysisRunIdRef = useRef(0);
  const activeVerdictRunIdRef = useRef(0);
  const debugTelemetry = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('debugTelemetry') === '1';
  const isAutomation = typeof navigator !== 'undefined' && navigator.webdriver === true;
  const showLabDebugPanels = (
    typeof window !== 'undefined'
      && (
        new URLSearchParams(window.location.search).get('debugPanels') === '1'
        || new URLSearchParams(window.location.search).get('demoFactory') === '1'
      )
  );
  const [echoActionStatus, setEchoActionStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [echoActionError, setEchoActionError] = useState<string | null>(null);

  // Phase 3: LLM Reasoning state
  const [llmGuidance, setLLMGuidance] = useState<any>(null);

  // Phase 4: Listening Pass Card state
  const [listeningPassData, setListeningPassData] = useState<any>(null);

  // Vocal intelligence — analysis pipeline results + auto genre
  const [vocalAnalysisResult, setVocalAnalysisResult] = useState<import('./services/vocal/vocalAnalysisPipeline').VocalAnalysisResult | null>(null);
  const [vocalAnalysisApplied, setVocalAnalysisApplied] = useState(false);
  const [detectedGenre, setDetectedGenre] = useState<string | null>(null);

  // Platform export — decoded AudioBuffer of the Grammy-mastered result
  const [masteredBuffer, setMasteredBuffer] = useState<AudioBuffer | null>(null);
  const [beatBpm, setBeatBpm] = useState<number | null>(null);

  // Mix Intelligence Report state
  const [mixIntelData, setMixIntelData] = useState<import('./components/MixIntelligenceReport').MixIntelligenceData | null>(null);
  const [showMixIntel, setShowMixIntel] = useState(false);

  // Mastering Certificate state
  const [certificateData, setCertificateData] = useState<{
    trackName?: string; gradeLabel: string; gradeEmoji: string;
    lufs: number; truePeak?: number; genre?: string;
    engine: 'python' | 'browser'; date: Date; dynamicRange?: number;
  } | null>(null);
  const [showCertificate, setShowCertificate] = useState(false);

  // Processing state
  const [currentConfig, setCurrentConfig] = useState<ProcessingConfig>({});
  const [isCommitting, setIsCommitting] = useState(false);
  const [isAbComparing, setIsAbComparing] = useState(false);
  const [revisionLog, setRevisionLog] = useState<RevisionEntry[]>([]);
  const [snapshotAId, setSnapshotAId] = useState<string | null>(null);
  const [snapshotBId, setSnapshotBId] = useState<string | null>(null);
  const [snapshotABActive, setSnapshotABActive] = useState(false);
  const [snapshotALabel, setSnapshotALabel] = useState<string | null>(null);
  const [snapshotBLabel, setSnapshotBLabel] = useState<string | null>(null);
  const [hasAppliedChanges, setHasAppliedChanges] = useState(false); // Track if any processing has been applied
  const [originalBuffer, setOriginalBuffer] = useState<AudioBuffer | null>(null);

  // Meter readout under the player: real BS.1770 numbers for the original, and for the processed (B) signal
  // whenever it changes, measured off the main thread. Cached per buffer so a repeat set is free.
  const meterCacheRef = useRef(new WeakMap<AudioBuffer, MeterReading>());
  const measureCached = useCallback(async (buffer: AudioBuffer): Promise<MeterReading> => {
    const cached = meterCacheRef.current.get(buffer);
    if (cached) return cached;
    const reading = await measureMeterReading(buffer);
    meterCacheRef.current.set(buffer, reading);
    return reading;
  }, []);
  useEffect(() => {
    const fileToken = ++meterFileTokenRef.current;
    masteredMeterTokenRef.current += 1;
    setMeterReadout({ original: null, mastered: null, measuringMastered: false });
    if (!originalBuffer) return;
    measureCached(originalBuffer).then(
      (reading) => { if (meterFileTokenRef.current === fileToken) setMeterReadout((prev) => ({ ...prev, original: reading })); },
      (error) => console.warn('[App] Meter reading failed:', error),
    );
  }, [originalBuffer, measureCached]);
  useEffect(() => audioEngine.onProcessedBufferChange((buffer) => {
    const fileToken = meterFileTokenRef.current;
    const masteredToken = ++masteredMeterTokenRef.current;
    if (!buffer) {
      setMeterReadout((prev) => ({ ...prev, mastered: null, measuringMastered: false }));
      return;
    }
    const isCurrent = () => meterFileTokenRef.current === fileToken && masteredMeterTokenRef.current === masteredToken;
    setMeterReadout((prev) => ({ ...prev, mastered: null, measuringMastered: true }));
    measureCached(buffer).then(
      (reading) => { if (isCurrent()) setMeterReadout((prev) => ({ ...prev, mastered: reading, measuringMastered: false })); },
      (error) => {
        console.warn('[App] Processed meter reading failed:', error);
        if (isCurrent()) setMeterReadout((prev) => ({ ...prev, measuringMastered: false }));
      },
    );
  }), [measureCached]);
  const [activeRackTab, setActiveRackTab] = useState<'tape' | 'rack' | 'diagnostics'>('tape');
 // Keep pristine original
  const hasUserInitiatedProcessingRef = useRef(false);
  const autoMixAbortRef = useRef(false);

  // UI state
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [showRestoreDialog, setShowRestoreDialog] = useState(false);
  const [pendingSession, setPendingSession] = useState<SessionState | null>(null);
  const [lastImportedSessionSummary, setLastImportedSessionSummary] = useState<ImportedSessionSummary | null>(null);
  const [lastImportedStemBundleSummary, setLastImportedStemBundleSummary] = useState<ImportedStemBundleSummary | null>(null);
  const [showExportSharePrompt, setShowExportSharePrompt] = useState(false);
  const [exportShareCard, setExportShareCard] = useState<ShareableCard | null>(null);
  const [showExportShareModal, setShowExportShareModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showEvidenceLab, setShowEvidenceLab] = useState(false);
  const [showHistoryTimeline, setShowHistoryTimeline] = useState(false);
  const [showEchoChat, setShowEchoChat] = useState(false);
  const [, forceUpdate] = useState({});
  const [themeMode, setThemeMode] = useState<'light' | 'dark'>('dark');
  const [networkSettings, setNetworkSettings] = useState({ ssid: 'Echo WiFi', proxy: '', isLocal: true });
  const [showFriendlyTour, setShowFriendlyTour] = useState(false);
  const [friendlyTourStep, setFriendlyTourStep] = useState(0);
  const friendlyTourStartedRef = useRef(false);
  const [latestExportVerification, setLatestExportVerification] = useState<{
    fileName: string;
    manifestHash: string;
    signature: string;
    signedAt: number;
  } | null>(null);

  // ===== GHOST SYSTEM STATE =====
  const [showDemoMode, setShowDemoMode] = useState(false);

  // Sprint 4B: Session Share
  const [shareToastVisible, setShareToastVisible] = useState(false);
  const [viewerMode, setViewerMode] = useState(false);
  const [viewerSessionName, setViewerSessionName] = useState<string | null>(null);

  // Capability System - ACC Modal State (Phase 2.2.4)
  const [showAccModal, setShowAccModal] = useState(false);
  const [accToken, setAccToken] = useState<ConfirmationToken | null>(null);
  const [accReason, setAccReason] = useState('');
  const [accIsLoading, setAccIsLoading] = useState(false);
  const accHandlersRef = useRef<{
    confirm: ((response: string) => Promise<void>) | null;
    dismiss: (() => void) | null;
  }>({
    confirm: null,
    dismiss: null,
  });

  // AI Studio / Generated Song state
  const [generatedStems, setGeneratedStems] = useState<Stem[] | null>(null);

  // Processing Overlay State
  const [showProcessingOverlay, setShowProcessingOverlay] = useState(false);
  const [processingSteps, setProcessingSteps] = useState<string[]>([]);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);

  const [isAutoMixing, setIsAutoMixing] = useState(false);
  const [autoMixError, setAutoMixError] = useState<string | null>(null);
  const [autoMixProgress, setAutoMixProgress] = useState<{
    iteration: number;
    maxIterations: number;
    stage: string;
    score?: number;
  } | null>(null);
  const [autoMixMode, setAutoMixMode] = useState<'STANDARD' | 'FULL_STUDIO' | null>(null);
  const [fullStudioStatus, setFullStudioStatus] = useState<FullStudioStatus>('idle');

  // Phase 2: APL ProposalPanel State
  const [aplProposals, setAplProposals] = useState<APLProposal[]>([]);
  const [isAplScanning, setIsAplScanning] = useState(false);
  const [aplDataSource, setAplDataSource] = useState<'real' | 'demo'>('real');
  const [aplDataSourceReason, setAplDataSourceReason] = useState<string | null>(null);
  const [timelineState, setTimelineState] = useState<ReplayState>(INITIAL_TIMELINE_STATE);
  const [timelineActionHistory, setTimelineActionHistory] = useState<APLProposal[]>([]);
  const [timelineHashHistory, setTimelineHashHistory] = useState<string[]>([]);
  const [timelineScrubIndex, setTimelineScrubIndex] = useState(0);
  // Live copy of the scrub index. Multi-step dispatches (service templates) run in one closure, so the
  // captured state value goes stale after the first action and every later step was rejected as
  // "read-only preview" - leaving only step 1 of 8 applied while reporting success.
  const timelineScrubIndexRef = useRef(0);
  // Latest timeline state for deferred work (the mastered-preview render) that must not see stale closures.
  const timelineStateRef = useRef<typeof timelineState | null>(null);
  const masteredPreviewWantedRef = useRef(false);
  const [masteredPreviewTick, setMasteredPreviewTick] = useState(0);
  useEffect(() => {
    timelineScrubIndexRef.current = timelineScrubIndex;
  }, [timelineScrubIndex]);
  const [timelineOutputHash, setTimelineOutputHash] = useState<string>('pending');
  const [timelineHydrationMetrics, setTimelineHydrationMetrics] = useState<TimelineHydrationMetrics | null>(null);
  const [timelineDispatchError, setTimelineDispatchError] = useState<string | null>(null);
  const [timelineBranches, setTimelineBranches] = useState<BranchEntity[]>([]);
  const [activeTimelineBranchId, setActiveTimelineBranchId] = useState<string | null>(null);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [isTimelineDispatching, setIsTimelineDispatching] = useState(false);
  const [isApplyingServiceTemplate, setIsApplyingServiceTemplate] = useState(false);
  const [isTimelineIntentGenerating, setIsTimelineIntentGenerating] = useState(false);
  const [isTimelineExporting, setIsTimelineExporting] = useState(false);
  const [isTimelinePlaying, setIsTimelinePlaying] = useState(false);
  const [timelinePlayheadDisplaySec, setTimelinePlayheadDisplaySec] = useState(0);
  const [timelineTransportTick, setTimelineTransportTick] = useState(0);
  const timelineBranchRegistryRef = useRef<DeterministicBranchRegistry | null>(null);
  const timelineActionCounterRef = useRef(0);
  const timelinePlayheadSecondsRef = useRef(0);
  const timelineTransportRafRef = useRef<number | null>(null);

  // ===== PHASE 5: DAILY PROVING STATE =====
  const [systemHealthStatus, setSystemHealthStatus] = useState<'HEALTHY' | 'DEGRADED' | 'CRITICAL' | 'CHECKING'>('CHECKING');
  const [lastHealthCertificate, setLastHealthCertificate] = useState<any>(null);
  const [isInLockdown, setIsInLockdown] = useState(false);

  const AUTO_MIX_TARGET_SCORE = 90;
  const AUTO_MIX_MAX_ITERATIONS = 4;
  const appVersion = 'RC 1.0 (Adversarial Hardened)';
  const serviceTemplates = useMemo(() => listServiceTemplates(), []);
  const isFriendlyMode = engineMode === 'FRIENDLY';
  const premiumModeEnabled = isPremiumStackEnabled();
  const studioOperatingModeLabel = premiumModeEnabled ? 'Premium' : 'Sovereign (Zero-Cost)';
  const studioOperatingModeSubtitle = premiumModeEnabled
    ? 'Premium integrations enabled'
    : 'Zero-cost sovereign runtime';
  const studioOperatingModeBadgeClass = premiumModeEnabled
    ? 'border-violet-400/35 bg-violet-500/10 text-violet-200'
    : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200';
  useEffect(() => {
    debugTelemetryService.installGlobalErrorHandlers();
  }, []);

  // Sprint 4B: Load shared session from URL hash on mount
  useEffect(() => {
    loadShareFromCurrentURL().then(session => {
      if (session) {
        setViewerMode(true);
        setViewerSessionName(session.fileName);
        setCurrentConfig(session.currentConfig);
        if (session.originalMetrics) {
          setOriginalMetrics(session.originalMetrics);
        }
        // Clear hash so refresh doesn't re-trigger
        if (window.history.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        showNotification(`Viewing shared session: "${session.fileName}"`, 'info', 4000);
      }
    }).catch(() => { /* ignore */ });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = themeMode;
    if (themeMode === 'light') {
      root.classList.remove('theme-dark');
      root.classList.add('theme-light');
    } else {
      root.classList.remove('theme-light');
      root.classList.add('theme-dark');
    }
  }, [themeMode]);

  const syncTimelineBranchState = useCallback((branchId: string) => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry) return;

    setTimelineBranches(registry.listBranches());
    setActiveTimelineBranchId(branchId);
    setTimelineActionHistory(registry.getBranchActions(branchId));
    setTimelineHashHistory(registry.getBranchHashHistory(branchId));
  }, []);

  const initializeTimelineBranchRegistry = useCallback(async (baseState: ReplayState) => {
    const registry = await DeterministicBranchRegistry.create(baseState, {
      snapshotInterval: TIMELINE_SNAPSHOT_INTERVAL,
      rootBranchName: 'main',
      workspaceId: baseState.workspaceId,
    });
    timelineBranchRegistryRef.current = registry;
    timelineActionCounterRef.current = 0;

    const activeBranch = registry.getActiveBranch();
    const checkout = await registry.checkoutBranch(activeBranch.id);
    timelinePlayheadSecondsRef.current = 0;

    startTransition(() => {
      syncTimelineBranchState(activeBranch.id);
      setTimelineState(checkout.state);
      setTimelineOutputHash(checkout.outputStateHash);
      setTimelineScrubIndex(activeBranch.headIndex);
      setTimelineHydrationMetrics(checkout.metrics);
      setTimelinePlayheadDisplaySec(0);
      setTimelineDispatchError(null);
      setMergeError(null);
    });
  }, [syncTimelineBranchState]);

  const bindTimelineBuffers = useCallback((nextState: ReplayState) => {
    if (!originalBuffer || !assetRegistry || !audioPlaybackEngine) return;
    const sourceIds = new Set(
      nextState.regions
        .map((region) => region.sourceId)
        .filter((sourceId) => !assetRegistry.hasAsset(sourceId))
    );
    for (const sourceId of sourceIds) {
      audioPlaybackEngine.setRegionBuffer(sourceId, originalBuffer);
    }
  }, [assetRegistry, audioPlaybackEngine, originalBuffer]);

  const getTimelinePlayheadSeconds = useCallback(() => timelinePlayheadSecondsRef.current, []);

  useEffect(() => {
    if (!audioPlaybackEngine || isAutomation) return;
    let cancelled = false;
    void (async () => {
      try {
        await initializeTimelineBranchRegistry(INITIAL_TIMELINE_STATE);
        if (cancelled) return;
      } catch (error) {
        if (!cancelled) {
          console.error('[Timeline] Failed to initialize branching registry:', error);
          setTimelineDispatchError((error as Error).message);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioPlaybackEngine, initializeTimelineBranchRegistry, isAutomation]);

  useEffect(() => {
    if (!audioPlaybackEngine || isAutomation) return;
    let cancelled = false;

    void (async () => {
      try {
        await audioPlaybackEngine.init();
        bindTimelineBuffers(timelineState);
        await audioPlaybackEngine.syncState(timelineState);

        const duration = audioPlaybackEngine.getDuration();
        if (timelinePlayheadSecondsRef.current > duration) {
          timelinePlayheadSecondsRef.current = duration;
          setTimelinePlayheadDisplaySec(duration);
        }

        if (isTimelinePlaying) {
          audioPlaybackEngine.playFrom(timelinePlayheadSecondsRef.current);
        } else {
          audioPlaybackEngine.seek(timelinePlayheadSecondsRef.current);
        }

        if (!cancelled) {
          setTimelineTransportTick((tick) => tick + 1);
        }
      } catch (error) {
        if (!cancelled) {
          console.error('[TimelineTransport] Failed to reconcile audio graph:', error);
          setTimelineDispatchError((error as Error).message);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioPlaybackEngine, bindTimelineBuffers, isTimelinePlaying, timelineState, isAutomation]);

  useEffect(() => {
    if (!audioPlaybackEngine) return;
    if (!isTimelinePlaying) {
      if (timelineTransportRafRef.current !== null) {
        cancelAnimationFrame(timelineTransportRafRef.current);
        timelineTransportRafRef.current = null;
      }
      return;
    }

    let lastUiUpdateMs = 0;
    const tick = (now: number) => {
      const current = audioPlaybackEngine.getCurrentTime();
      const duration = audioPlaybackEngine.getDuration();
      timelinePlayheadSecondsRef.current = current;

      if (now - lastUiUpdateMs >= 80) {
        setTimelinePlayheadDisplaySec(current);
        setTimelineTransportTick((value) => value + 1);
        lastUiUpdateMs = now;
      }

      if (!audioPlaybackEngine.getIsPlaying() || (duration > 0 && current >= duration)) {
        setIsTimelinePlaying(false);
        setTimelinePlayheadDisplaySec(current);
        setTimelineTransportTick((value) => value + 1);
        timelineTransportRafRef.current = null;
        return;
      }

      timelineTransportRafRef.current = requestAnimationFrame(tick);
    };

    timelineTransportRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (timelineTransportRafRef.current !== null) {
        cancelAnimationFrame(timelineTransportRafRef.current);
        timelineTransportRafRef.current = null;
      }
    };
  }, [audioPlaybackEngine, isTimelinePlaying]);

  useEffect(() => {
    if (!audioPlaybackEngine) return;
    return () => {
      audioPlaybackEngine.stop();
      audioPlaybackEngine.dispose();
    };
  }, [audioPlaybackEngine]);

  useEffect(() => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry || !activeTimelineBranchId) return;

    let cancelled = false;
    const boundedIndex = Math.max(0, Math.min(timelineScrubIndex, registry.getBranchLength(activeTimelineBranchId)));
    const startMs = performance.now();

    void registry.hydrateBranchToIndex(activeTimelineBranchId, boundedIndex).then((result) => {
      if (cancelled) return;
      const durationMs = performance.now() - startMs;
      const metrics: TimelineHydrationMetrics = {
        ...result.metrics,
        durationMs,
      };

      if (durationMs > 16) {
        console.warn(
          `[Timeline] Scrub hydration exceeded frame budget: ${durationMs.toFixed(2)}ms (branch=${activeTimelineBranchId}, index=${boundedIndex}, replayed=${metrics.replayedActionCount}, snapshot=${metrics.fromSnapshotIndex})`
        );
      }

      startTransition(() => {
        setTimelineState(result.state);
        setTimelineOutputHash(result.outputStateHash);
        setTimelineHydrationMetrics(metrics);
      });
    }).catch((error) => {
      if (!cancelled) {
        console.error('[Timeline] Failed to hydrate scrubbed state:', error);
        setTimelineDispatchError((error as Error).message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTimelineBranchId, timelineActionHistory.length, timelineScrubIndex]);

  const isTimelinePreviewMode = timelineScrubIndex < timelineActionHistory.length;

  const handleTimelineDispatchAction = useCallback(async (request: TimelineActionRequest) => {
    if (!ExecutionBridge) {
      setTimelineDispatchError('Studio execution bridge is still initializing.');
      return false;
    }
    const registry = timelineBranchRegistryRef.current;
    if (!registry || !activeTimelineBranchId) {
      setTimelineDispatchError('Branch registry is not initialized yet.');
      return false;
    }
    if (isTimelineDispatching) return false;
    if (timelineScrubIndexRef.current < registry.getBranchLength(activeTimelineBranchId)) {
      setTimelineDispatchError('Timeline is in read-only preview mode. Jump to latest or restore before editing.');
      return false;
    }

    setIsTimelineDispatching(true);
    setTimelineDispatchError(null);

    try {
      const currentTimelineState = timelineState;
      const proposalIndex = timelineActionCounterRef.current++;
      const proposalId = deterministicId('timeline-proposal', {
        index: proposalIndex,
        actionType: request.actionType,
        trackId: request.trackId,
        parameters: request.parameters,
      });

      const fallbackTrackId = request.trackId || currentTimelineState.tracks[0]?.trackId || 'track-main';
      const fallbackTrackName = request.trackName
        || currentTimelineState.tracks.find((track) => track.trackId === fallbackTrackId)?.trackName
        || fallbackTrackId;

      const proposal: APLProposal = {
        proposalId,
        trackId: fallbackTrackId,
        trackName: fallbackTrackName,
        action: {
          type: request.actionType,
          description: request.description || `${request.actionType} dispatched from timeline`,
          parameters: request.parameters,
        },
        evidence: {
          metric: 'timeline-user-intent',
          currentValue: proposalIndex,
          targetValue: proposalIndex + 1,
          rationale: 'Timeline UI dispatches canonical APL actions through the execution bridge.',
        },
        confidence: 1,
        provenance: {
          engine: 'CLASSICAL',
          confidence: 1,
        },
        signalIntelligence: {} as any,
      };

      const session = await executionSessionService.getSession();
      const now = Date.now();
      const nonce = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `timeline-nonce-${now}-${Math.random().toString(36).slice(2)}`;
      const sourceHash = deterministicId('timeline-source', {
        proposalId,
        actionType: proposal.action.type,
        parameters: proposal.action.parameters,
      });
      const contextId = `${currentTimelineState.workspaceId}:${proposalId}`;

      const unsignedPayload: ExecutionPayload = {
        proposalId,
        actionType: proposal.action.type,
        parameters: proposal.action.parameters,
        aaContext: {
          contextId,
          sourceHash,
          timestamp: now,
          sessionId: session.sessionId,
          nonce,
          signatureVersion: session.signatureVersion,
          signature: '',
          workspaceId: currentTimelineState.workspaceId,
          actorId: 'human:timeline-editor',
          actorType: 'HUMAN',
          generatorId: 'timeline-ui-v1',
        },
      };

      const signature = await signExecutionPayload(unsignedPayload, session.sessionSecret);
      const sealedPayload: ExecutionPayload = {
        ...unsignedPayload,
        aaContext: {
          ...unsignedPayload.aaContext,
          signature,
        },
      };

      const executionResult = await ExecutionBridge.dispatch(sealedPayload);
      if (!executionResult.success) {
        throw new Error(executionResult.error || 'Execution bridge rejected timeline action.');
      }

      const replayResult = await registry.appendToActiveBranch(proposal);
      const nextHistoryLength = registry.getBranchLength(activeTimelineBranchId);
      timelineScrubIndexRef.current = nextHistoryLength;
      startTransition(() => {
        syncTimelineBranchState(activeTimelineBranchId);
        setTimelineState(replayResult.state);
        setTimelineOutputHash(replayResult.outputStateHash);
        setTimelineHydrationMetrics(replayResult.metrics);
        setTimelineScrubIndex(nextHistoryLength);
      });
      return true;
    } catch (error) {
      console.error('[Timeline] Dispatch failed:', error);
      setTimelineDispatchError((error as Error).message);
      return false;
    } finally {
      setIsTimelineDispatching(false);
    }
  }, [ExecutionBridge, activeTimelineBranchId, isTimelineDispatching, syncTimelineBranchState, timelineScrubIndex, timelineState]);

  const handleTimelineScrubChange = useCallback((index: number) => {
    const registry = timelineBranchRegistryRef.current;
    const maxIndex = (registry && activeTimelineBranchId)
      ? registry.getBranchLength(activeTimelineBranchId)
      : timelineActionHistory.length;
    const bounded = Math.max(0, Math.min(index, maxIndex));
    setTimelineScrubIndex(bounded);
  }, [activeTimelineBranchId, timelineActionHistory.length]);

  const handleTimelineJumpLatest = useCallback(() => {
    const registry = timelineBranchRegistryRef.current;
    if (registry && activeTimelineBranchId) {
      setTimelineScrubIndex(registry.getBranchLength(activeTimelineBranchId));
    } else {
      setTimelineScrubIndex(timelineActionHistory.length);
    }
    setTimelineDispatchError(null);
  }, [activeTimelineBranchId, timelineActionHistory.length]);

  const handleTimelineRestoreToIndex = useCallback((index: number) => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry || !activeTimelineBranchId) {
      setTimelineDispatchError('Branch registry is not initialized yet.');
      return;
    }
    void (async () => {
      const bounded = Math.max(0, Math.min(index, registry.getBranchLength(activeTimelineBranchId)));
      try {
        const restored = await registry.restoreBranchToIndex(activeTimelineBranchId, bounded);
        startTransition(() => {
          syncTimelineBranchState(activeTimelineBranchId);
          setTimelineState(restored.state);
          setTimelineOutputHash(restored.outputStateHash);
          setTimelineHydrationMetrics(restored.metrics);
          setTimelineScrubIndex(bounded);
          setTimelineDispatchError(null);
        });
      } catch (error) {
        setTimelineDispatchError((error as Error).message);
      }
    })();
  }, [activeTimelineBranchId, syncTimelineBranchState]);

  const handleTimelineCheckoutBranch = useCallback(async (branchId: string) => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry || !branchId || isTimelineDispatching) return;
    if (activeTimelineBranchId === branchId) return;

    setIsTimelineDispatching(true);
    setTimelineDispatchError(null);
    setMergeError(null);
    try {
      const checkout = await registry.checkoutBranch(branchId);
      startTransition(() => {
        syncTimelineBranchState(branchId);
        setTimelineState(checkout.state);
        setTimelineOutputHash(checkout.outputStateHash);
        setTimelineHydrationMetrics(checkout.metrics);
        setTimelineScrubIndex(checkout.branch.headIndex);
      });
    } catch (error) {
      setTimelineDispatchError((error as Error).message);
    } finally {
      setIsTimelineDispatching(false);
    }
  }, [activeTimelineBranchId, isTimelineDispatching, syncTimelineBranchState]);

  const handleTimelineBranchFromState = useCallback(async (index: number, explicitName?:string) => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry || !activeTimelineBranchId || isTimelineDispatching) return;

    const suggested = `branch-${index}`;
    const rawName = explicitName ?? (typeof window !== 'undefined'
      ? window.prompt('New branch name', suggested)
      : suggested);
    const branchName = rawName?.trim();
    if (!branchName) return;

    setIsTimelineDispatching(true);
    setTimelineDispatchError(null);
    setMergeError(null);
    try {
      const fork = await registry.forkBranch(index, branchName);
      const checkout = await registry.checkoutBranch(fork.id);
      startTransition(() => {
        syncTimelineBranchState(fork.id);
        setTimelineState(checkout.state);
        setTimelineOutputHash(checkout.outputStateHash);
        setTimelineHydrationMetrics(checkout.metrics);
        setTimelineScrubIndex(checkout.branch.headIndex);
      });
    } catch (error) {
      setTimelineDispatchError((error as Error).message);
    } finally {
      setIsTimelineDispatching(false);
    }
  }, [activeTimelineBranchId, isTimelineDispatching, syncTimelineBranchState]);

  const handleTimelineMergeBranches = useCallback(async (params: {
    sourceBranchId: string;
    targetBranchId: string;
    strategy: MergeStrategy;
  }) => {
    const registry = timelineBranchRegistryRef.current;
    if (!registry || isTimelineDispatching) return false;

    setIsTimelineDispatching(true);
    setMergeError(null);
    setTimelineDispatchError(null);

    try {
      const merged = await registry.mergeBranches(
        params.sourceBranchId,
        params.targetBranchId,
        params.strategy
      );

      if (activeTimelineBranchId === params.targetBranchId) {
        const checkout = await registry.checkoutBranch(params.targetBranchId);
        startTransition(() => {
          syncTimelineBranchState(params.targetBranchId);
          setTimelineState(checkout.state);
          setTimelineOutputHash(checkout.outputStateHash);
          setTimelineHydrationMetrics(checkout.metrics);
          setTimelineScrubIndex(merged.headIndex);
          setShowMergeModal(false);
        });
      } else {
        startTransition(() => {
          setTimelineBranches(registry.listBranches());
          setShowMergeModal(false);
        });
      }
      return true;
    } catch (error) {
      const message = (error as Error).message;
      setMergeError(message);
      setTimelineDispatchError(message);
      return false;
    } finally {
      setIsTimelineDispatching(false);
    }
  }, [activeTimelineBranchId, isTimelineDispatching, syncTimelineBranchState]);

  const handleTimelinePlay = useCallback(async () => {
    if (!audioPlaybackEngine) {
      setTimelineDispatchError('Studio engine is still initializing.');
      return;
    }
    try {
      await audioPlaybackEngine.resume();
      bindTimelineBuffers(timelineState);
      await audioPlaybackEngine.syncState(timelineState);
      audioPlaybackEngine.playFrom(timelinePlayheadSecondsRef.current);
      setIsTimelinePlaying(true);
      setTimelineTransportTick((value) => value + 1);
    } catch (error) {
      console.error('[TimelineTransport] Play failed:', error);
      setTimelineDispatchError((error as Error).message);
      setIsTimelinePlaying(false);
    }
  }, [audioPlaybackEngine, bindTimelineBuffers, timelineState]);

  const handleTimelinePause = useCallback(() => {
    if (!audioPlaybackEngine) return;
    audioPlaybackEngine.pause();
    const current = audioPlaybackEngine.getCurrentTime();
    timelinePlayheadSecondsRef.current = current;
    setTimelinePlayheadDisplaySec(current);
    setTimelineTransportTick((value) => value + 1);
    setIsTimelinePlaying(false);
  }, [audioPlaybackEngine]);

  const handleTimelineStop = useCallback(() => {
    if (!audioPlaybackEngine) return;
    audioPlaybackEngine.stop();
    timelinePlayheadSecondsRef.current = 0;
    setTimelinePlayheadDisplaySec(0);
    setTimelineTransportTick((value) => value + 1);
    setIsTimelinePlaying(false);
  }, [audioPlaybackEngine]);

  const handleTimelineSeek = useCallback((timeSec: number) => {
    if (!audioPlaybackEngine) return;
    audioPlaybackEngine.seek(timeSec);
    const current = audioPlaybackEngine.getCurrentTime();
    timelinePlayheadSecondsRef.current = current;
    setTimelinePlayheadDisplaySec(current);
    setTimelineTransportTick((value) => value + 1);
  }, [audioPlaybackEngine]);

  const timelineProvenanceEvents = useMemo(() => {
    const proposalMeta = new Map<string, { actorId: string; timestamp: number }>();
    for (const entry of provenanceLedger.getEntries()) {
      proposalMeta.set(entry.proposalId, {
        actorId: entry.actor.id,
        timestamp: entry.timestamp,
      });
    }

    return timelineActionHistory.map((proposal, index) => {
      const meta = proposalMeta.get(proposal.proposalId);
      return {
        proposalId: proposal.proposalId,
        actionType: proposal.action.type,
        actorId: meta?.actorId || 'human:timeline-editor',
        timestamp: meta?.timestamp || Date.now() + index,
      };
    });
  }, [timelineActionHistory]);

  const handleResetToOriginal = useCallback(() => {
    audioEngine.resetToOriginal();
    setHasAppliedChanges(false);
    setSnapshotABActive(false);
    setSnapshotAId(null);
    setSnapshotBId(null);
    setSnapshotALabel(null);
    setSnapshotBLabel(null);
  }, []);
  const pitchTag = currentConfig.pitch?.enabled ? (isAbComparing ? 'Pitch OFF' : 'Pitch ON') : null;
  const abPanelLabel = snapshotABActive
    ? `Listening to ${isAbComparing ? (snapshotALabel || 'Snapshot A') : (snapshotBLabel || 'Snapshot B')}`
    : (!hasAppliedChanges
      ? t('ab.noChanges')
      : isAbComparing
        ? `${t('ab.original')}${pitchTag ? ` · ${pitchTag}` : ''}`
        : `${t('ab.processed')}${pitchTag ? ` · ${pitchTag}` : ''}`);
  const abFloatingLabel = snapshotABActive
    ? (isAbComparing ? 'Snapshot A' : 'Snapshot B')
    : !hasAppliedChanges ? 'No changes' : pitchTag ? pitchTag : (isAbComparing ? 'Original' : 'Processed');
  const abDisabled = snapshotABActive ? false : !hasAppliedChanges;
  const friendlyTourSteps = [
    {
      title: 'Add your song',
      body: 'Drop in a finished song (WAV or MP3). Adding it never changes your file.',
      targetSelector: '#studio-upload-card',
      // On a phone the upload card already says this and fills the screen, so the tour waits for the song.
      hideOnSmallScreens: true,
    },
    {
      title: 'Pick a result',
      body: 'Choose what you want: a clean vocal, or a loud finished song. Nothing is saved until you download.',
      targetSelector: '#studio-analysis-card',
    },
    {
      title: 'Listen',
      body: 'Press Play to hear the new sound.',
      targetSelector: '#studio-processing-card',
    },
    {
      title: 'Compare',
      body: 'A/B switches between your original and the new sound, so you can hear what changed.',
      targetSelector: '[data-tour-target="studio-ab-toggle"]',
    },
    {
      title: 'Download',
      body: 'When it sounds right, press Download your song.',
      targetSelector: '[data-testid="download-song"], [data-testid="timeline-export-wav"]',
    },
  ];

  // Notification System State
  const [notifications, setNotifications] = useState<Array<{
    id: string;
    message: string;
    type: NotificationType;
    duration?: number;
  }>>([]);

  // Helper to show notifications
  const showNotification = useCallback((message: string, type: NotificationType = 'info', duration?: number) => {
    const id = `notification-${Date.now()}-${Math.random()}`;
    setNotifications(prev => [...prev, { id, message, type, duration }]);
  }, []);

  const handleTimelineGenerateIntent = useCallback(async (intent: string, trackId: string) => {
    if (!aiAgentService) {
      showNotification('Studio AI is still initializing.', 'info', 2400);
      return;
    }
    if (isTimelineIntentGenerating) return;
    const trimmedIntent = intent.trim();
    if (!trimmedIntent) return;

    const trackName = timelineState.tracks.find((track) => track.trackId === trackId)?.trackName || trackId;

    setIsTimelineIntentGenerating(true);
    try {
      const proposals = await aiAgentService.generateProposals(trimmedIntent, {
        trackId,
        trackName,
        workspaceId: timelineState.workspaceId,
      });

      if (!proposals.length) {
        showNotification('AI orchestrator produced no actions for this intent.', 'warning', 2600);
        return;
      }

      setAplProposals((prev) => {
        const deduped = new Map(prev.map((proposal) => [proposal.proposalId, proposal]));
        for (const proposal of proposals) {
          deduped.set(proposal.proposalId, proposal);
        }
        return Array.from(deduped.values());
      });
      setAplDataSource('real');
      setAplDataSourceReason(null);
      showNotification(`Generated ${proposals.length} AI proposal(s). Review and authorize in ACC.`, 'success', 3000);
    } catch (error) {
      showNotification(`AI orchestration failed: ${(error as Error).message}`, 'error', 3500);
    } finally {
      setIsTimelineIntentGenerating(false);
    }
  }, [aiAgentService, isTimelineIntentGenerating, showNotification, timelineState.tracks, timelineState.workspaceId]);

  const handleApplyServiceTemplate = useCallback(async (templateId: string) => {
    if (isApplyingServiceTemplate || isTimelineDispatching) return false;

    const template = serviceTemplates.find((entry) => entry.templateId === templateId);
    if (!template) {
      showNotification(`Unknown template: ${templateId}`, 'error', 2600);
      return false;
    }

    const registry = timelineBranchRegistryRef.current;
    if (registry && activeTimelineBranchId && timelineScrubIndex < registry.getBranchLength(activeTimelineBranchId)) {
      showNotification('Jump to latest timeline state before applying a service template.', 'warning', 3200);
      return false;
    }

    const targetTrack = timelineState.tracks[0];
    if (!targetTrack) {
      showNotification('No target track is available for template application.', 'error', 2800);
      return false;
    }

    const proposals = buildServiceTemplateProposals(template, {
      trackId: targetTrack.trackId,
      trackName: targetTrack.trackName,
      confidence: 0.99,
      generatorId: `service-template/${template.templateId}`,
    });

    // Picking a result replaces the last one instead of stacking on it. Earlier presets' inserts (instance
    // ids starting "tpl-") come out, and the track gain goes back to where it was before the first preset,
    // so "Make it loud" after "Polish my vocal" is the loud master alone, not both chains plus double gain.
    const presetCleanupSteps: Array<{ actionType: 'REMOVE_PLUGIN' | 'GAIN_ADJUSTMENT'; description: string; parameters: Record<string, unknown> }> = [];
    {
      const incomingIds = new Set(
        template.actions
          .map((action) => (action.parameters as Record<string, unknown> | undefined)?.instanceId)
          .filter((id): id is string => typeof id === 'string'),
      );
      for (const insert of targetTrack.inserts || []) {
        if (insert.instanceId.startsWith('tpl-') && !incomingIds.has(insert.instanceId)) {
          presetCleanupSteps.push({
            actionType: 'REMOVE_PLUGIN',
            description: `[${template.name}] Remove earlier preset insert ${insert.instanceId}`,
            parameters: { instanceId: insert.instanceId },
          });
        }
      }
      const baseline = presetGainBaselineRef.current;
      if (!baseline || baseline.source !== originalBuffer || baseline.trackId !== targetTrack.trackId) {
        presetGainBaselineRef.current = { source: originalBuffer, trackId: targetTrack.trackId, gainDb: targetTrack.gainDb };
      } else {
        const gainDelta = Math.round((baseline.gainDb - targetTrack.gainDb) * 1e6) / 1e6;
        if (gainDelta !== 0) {
          presetCleanupSteps.push({
            actionType: 'GAIN_ADJUSTMENT',
            description: `[${template.name}] Reset gain from the earlier preset`,
            parameters: { gainDb: gainDelta },
          });
        }
      }
    }

    setAplProposals((prev) => {
      const deduped = new Map(prev.map((proposal) => [proposal.proposalId, proposal]));
      for (const proposal of proposals) {
        deduped.set(proposal.proposalId, proposal);
      }
      return Array.from(deduped.values());
    });
    setAplDataSource('real');
    setAplDataSourceReason(null);

    setIsApplyingServiceTemplate(true);
    try {
      for (const step of presetCleanupSteps) {
        const ok = await handleTimelineDispatchAction({
          // Same cast the template steps below use: the engine takes gain steps the editor UI does not offer.
          actionType: step.actionType as TimelineActionRequest['actionType'],
          trackId: targetTrack.trackId,
          trackName: targetTrack.trackName,
          description: step.description,
          parameters: { ...step.parameters, trackId: targetTrack.trackId, trackName: targetTrack.trackName },
        });
        if (!ok) {
          throw new Error(`clearing the earlier preset was rejected, so ${template.name} was not applied`);
        }
      }
      let stepNumber = 0;
      for (const proposal of proposals) {
        stepNumber += 1;
        const ok = await handleTimelineDispatchAction({
          actionType: proposal.action.type as TimelineActionRequest['actionType'],
          trackId: targetTrack.trackId,
          trackName: targetTrack.trackName,
          description: `[${template.name}] ${proposal.action.description}`,
          parameters: {
            ...proposal.action.parameters,
            trackId: targetTrack.trackId,
            trackName: targetTrack.trackName,
          },
        });
        if (!ok) {
          throw new Error(`step ${stepNumber} of ${proposals.length} was rejected, so ${template.name} was not fully applied`);
        }
      }
      masteredPreviewWantedRef.current = true;
      setMasteredPreviewTick((tick) => tick + 1);
      showNotification(`${template.name} applied with ${proposals.length} deterministic steps.`, 'success', 3200);
      return true;
    } catch (error) {
      showNotification(`Template apply failed: ${(error as Error).message}`, 'error', 3600);
      return false;
    } finally {
      setIsApplyingServiceTemplate(false);
    }
  }, [
    activeTimelineBranchId,
    handleTimelineDispatchAction,
    isApplyingServiceTemplate,
    isTimelineDispatching,
    originalBuffer,
    serviceTemplates,
    showNotification,
    timelineScrubIndex,
    timelineState.tracks,
  ]);

  useEffect(() => {
    if (!showPackEntry || !packRecipe || timelineState.workspaceId !== packRecipe.workspaceId) return;
    if (packRecipe.serial !== packRecipeSerial.current || packRecipe.serial === packStartedRecipe.current) return;
    packStartedRecipe.current = packRecipe.serial;
    void handleApplyServiceTemplate(packRecipe.id).then(ok => {
      if (ok || packRecipe.serial !== packRecipeSerial.current) return;
      setPackWorking(false);
      setPackError('The selected recipe did not complete. Your source and any completed result are still available.');
    });
  }, [showPackEntry, packRecipe, timelineState.workspaceId, handleApplyServiceTemplate]);

  const handleTimelineExportOffline = useCallback(async (autoDownload=true) => {
    console.log('[App] Export clicked', { isTimelineExporting, isTimelineDispatching, hasApplyingTemplate: isApplyingServiceTemplate });
    if (!offlineRenderService || !assetRegistry) {
      showNotification('Studio export engine is still initializing.', 'info', 2400);
      return;
    }
    if (isTimelineExporting) return;
    console.log('[App] Starting export, isApplyingServiceTemplate=', isApplyingServiceTemplate);
    setIsTimelineExporting(true);
    try {
      let exportState = timelineState;
      console.log('[App] Export state prepared with', { regions: exportState.regions.length, tracks: exportState.tracks.length });
      if (originalBuffer && timelineState.regions.length === 1) {
        const onlyRegion = timelineState.regions[0];
        const sourceDurationSec = Math.max(0.001, roundTimelineNumber(originalBuffer.duration || 0, 6));
        const timelineDurationSec = Math.max(0.001, roundTimelineNumber(onlyRegion.durationSec || 0, 6));
        const shouldHealDuration =
          onlyRegion.sourceId === DEFAULT_TIMELINE_REGION_SOURCE_ID
          && Math.abs(sourceDurationSec - timelineDurationSec) > 0.25;
        if (shouldHealDuration) {
          const healedState = createTimelineStateFromAudioBuffer(originalBuffer as AudioBufferLike);
          const replayed = await runDeterministicReplay(healedState, timelineActionHistory, {
            workspaceId: healedState.workspaceId,
          });
          exportState = replayed.outputState;
          showNotification('Timeline duration auto-synced to uploaded audio before export.', 'info', 2200);
        }
      }

      const fallbackRegionBuffers: Record<string, AudioBufferLike> = {};
      if (originalBuffer) {
        const unresolvedSourceIds = Array.from(new Set(
          exportState.regions
            .map((region) => region.sourceId)
            .filter((sourceId) => sourceId && !assetRegistry.hasAsset(sourceId))
        ));
        for (const sourceId of unresolvedSourceIds) {
          if (typeof sourceId === 'string') {
            fallbackRegionBuffers[sourceId] = originalBuffer;
          }
        }
      }

      const baseFileName = (currentFileName || 'timeline-export').replace(/\.[^.]+$/, '');
      const result = await offlineRenderService.renderTimelineToWav({
        timelineState: exportState,
        audioFileName: `${baseFileName}-timeline.wav`,
        creatorId: 'human:timeline-editor',
        fallbackRegionBuffers,
        autoDownload,
      });
      setLatestExportVerification({
        fileName: result.audioFileName,
        manifestHash: result.signedManifest.manifestHash,
        signature: result.signedManifest.signature,
        signedAt: result.signedManifest.signedAt,
      });
      if(autoDownload)showNotification(`Exported ${result.audioFileName} with signed provenance manifest.`, 'success', 3500);
      return result;
    } catch (error) {
      showNotification(`Offline export failed: ${(error as Error).message}`, 'error', 4000);
    } finally {
      setIsTimelineExporting(false);
    }
  }, [assetRegistry, currentFileName, isTimelineExporting, offlineRenderService, originalBuffer, showNotification, timelineActionHistory, timelineState]);

  // After a one-tap preset, render the mastered result and load it as the processed signal, so the main
  // Play button and A/B toggle play exactly what Export will contain (they used to play the untouched file).
  timelineStateRef.current = timelineState;
  useEffect(() => {
    if (!masteredPreviewWantedRef.current) return;
    const timer = window.setTimeout(() => {
      if (!masteredPreviewWantedRef.current) return;
      masteredPreviewWantedRef.current = false;
      const state = timelineStateRef.current;
      const packSerial = packRecipeSerial.current;
      const packId = showPackEntry ? packRecipeId.current : null;
      if (!offlineRenderService || !assetRegistry || !originalBuffer || !state) {
        if (packId) {
          setPackWorking(false);
          setPackError('The render service is not ready yet. Try again when it is available.');
        }
        return;
      }
      void (async () => {
        try {
          const fallbackRegionBuffers: Record<string, AudioBufferLike> = {};
          for (const region of state.regions) {
            const sourceId = region.sourceId;
            if (typeof sourceId === 'string' && sourceId && !assetRegistry.hasAsset(sourceId)) {
              fallbackRegionBuffers[sourceId] = originalBuffer as unknown as AudioBufferLike;
            }
          }
          const result = await offlineRenderService.renderTimelineToWav({
            timelineState: state,
            audioFileName: packId ? (currentFileName||'echo-master').replace(/\.[^.]+$/, '')+'-master.wav' : 'mastered-preview.wav',
            creatorId: 'human:timeline-editor',
            fallbackRegionBuffers,
            autoDownload: false,
          });
          const decoded = await new OfflineAudioContext(2, 1, originalBuffer.sampleRate)
            .decodeAudioData(await result.audioBlob.arrayBuffer());
          if (packId && packSerial !== packRecipeSerial.current) return;
          masteredPreviewBufferRef.current = decoded;
          audioEngine.setProcessedBuffer(decoded);
          audioEngine.enableProcessedSignal();
          setHasAppliedChanges(true);
          setIsAbComparing(false);
          if (packId) {
            setPackRender({source:originalBuffer,result:decoded,artifact:result,recipeId:packId});
            setPackCompareOriginal(false);
            setPackWorking(false);
            setPackError(null);
          }
        } catch (previewError) {
          console.warn('[App] Mastered preview render failed (export is unaffected):', previewError);
          if (packId && packSerial === packRecipeSerial.current) {
            setPackWorking(false);
            setPackError('The new WAV could not be rendered. Keep listening to your source or try the recipe again.');
          }
        }
      })();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [masteredPreviewTick, timelineState, offlineRenderService, assetRegistry, originalBuffer, showPackEntry, currentFileName]);

  const beginVerdictRun = useCallback(() => {
    activeVerdictRunIdRef.current += 1;
    const runId = activeVerdictRunIdRef.current;
    setLatestEngineVerdictRunId(runId);
    setLatestEngineVerdict(null);
    setLatestEngineVerdictReason(null);
    return runId;
  }, []);

  const syncEngineVerdict = useCallback((verdict: 'accept' | 'warn' | 'block', reason?: string, runId?: number) => {
    const effectiveRunId = runId ?? activeVerdictRunIdRef.current;
    if (effectiveRunId !== activeVerdictRunIdRef.current) {
      return;
    }
    setLatestEngineVerdict(verdict);
    setLatestEngineVerdictReason(reason ?? null);
    setLatestEngineVerdictRunId(effectiveRunId);
    if (verdict === 'block') {
      setEchoReportStatus('error');
    }
  }, []);

  const runDiagnosticStressTest = useCallback(async () => {
    try {
      const verdictRunId = beginVerdictRun();
      console.log('🚀 [Diagnostic] Generating synthetic high-transiency stem...');

      const sampleRate = audioEngine.getSampleRate() || 44100;
      const syntheticBuffer = await generateStressStem(sampleRate);
      const sourceDR = calculateLoudnessRange(syntheticBuffer);
      console.log(`📊 [Diagnostic] Original DR: ${sourceDR.toFixed(2)}dB`);

      const baseMetrics = mixAnalysisService.analyzeStaticMetrics(syntheticBuffer);
      baseMetrics.lufs = {
        integrated: baseMetrics.rms + 3,
        shortTerm: baseMetrics.rms + 3,
        momentary: baseMetrics.rms + 3,
        loudnessRange: baseMetrics.crestFactor,
        truePeak: baseMetrics.peak,
      };

      const { generateProcessingActions, analyzeAudioBuffer } = await import('./services/masteringAnalyzer');
      const report = analyzeAudioBuffer(syntheticBuffer, baseMetrics);
      const actions = generateProcessingActions(baseMetrics).map((action) => ({
        ...action,
        isSelected: true,
      }));

      await audioProcessingPipeline.loadAudio(syntheticBuffer);
      const result = await audioProcessingPipeline.processAudio(actions, { preservationMode: 'competitive' });
      const finalDR = calculateLoudnessRange(result.processedBuffer);
      const drReduction = sourceDR - finalDR;

      console.log(`✅ [Diagnostic] Final DR: ${finalDR.toFixed(2)}dB`);
      console.log(`🛡️ [Diagnostic] DR Reduction: ${drReduction.toFixed(2)}dB`);
      console.log(`🧠 [Diagnostic] HII: ${Math.round(report.humanIntentIndex ?? report.score?.total ?? 0)} | Δ(Q-C): ${(report.shadowDelta ?? 0).toFixed(2)} | confidence: ${(report.quantumConfidence ?? 0).toFixed(3)}`);

      if (result.preservation.blocked) {
        const reason = result.preservation.reason || 'Diagnostic processing blocked by preservation guard.';
        console.warn(`🚫 [Diagnostic] ${reason}`);
        syncEngineVerdict('block', reason, verdictRunId);
      } else if (drReduction <= 2.05) {
        console.log('🌟 [Diagnostic] DOCTRINE VERIFIED: hard ceiling enforced.');
        syncEngineVerdict('accept', 'Diagnostic stress test passed.', verdictRunId);
      } else {
        const reason = `Doctrine breach risk: DR reduction ${drReduction.toFixed(2)}dB > 2.0dB cap`;
        console.error(`🚨 [Diagnostic] ${reason}`);
        syncEngineVerdict('block', reason, verdictRunId);
      }

      // Bind diagnostic result to UI state for immediate A/B inspection.
      setOriginalBuffer(syntheticBuffer);
      setOriginalMetrics(baseMetrics);
      setProcessedMetrics(result.metrics);
      setAnalysisResult({
        metrics: result.metrics,
        suggestions: buildSuggestionsFromActions(actions),
        actions,
        genrePrediction: 'Diagnostic Stress Stem',
        frequencyData: [],
        mixReadiness: 'in_progress',
      });
      setShadowTelemetry({
        analysisRunId: analysisRunIdRef.current,
        classicalScore: report.score?.total,
        quantumScore: report.quantumScore,
        shadowDelta: report.shadowDelta,
        quantumConfidence: report.quantumConfidence,
        humanIntentIndex: report.humanIntentIndex,
        intentCoreActive: report.intentCoreActive,
      });
      audioEngine.setProcessedBuffer(result.processedBuffer);
      audioEngine.enableProcessedSignal();
      setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing
      setHasAppliedChanges(true);
      setCurrentFileName('Synthetic Stress Stem');
      setAppState(AppState.READY);
      showNotification('Diagnostic stress stem completed. Check console for doctrine logs.', 'info', 3500);
    } catch (error) {
      console.error('🚨 [Diagnostic] Stress test failed:', error);
      showNotification('Diagnostic stress test failed: ' + (error as Error).message, 'error', 4000);
    }
  }, [beginVerdictRun, showNotification, syncEngineVerdict]);

  useEffect(() => {
    window.runESLDiagnostic = runDiagnosticStressTest;
    return () => {
      delete window.runESLDiagnostic;
    };
  }, [runDiagnosticStressTest]);

  const dismissNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  useEffect(() => {
    if (!latestExportVerification) return;
    const timeoutId = window.setTimeout(() => {
      setLatestExportVerification(null);
    }, 10000);
    return () => window.clearTimeout(timeoutId);
  }, [latestExportVerification]);

  const dismissFriendlyTour = useCallback(() => {
    setShowFriendlyTour(false);
    try {
      sessionStorage.setItem(FRIENDLY_TOUR_SESSION_DISMISSED_KEY, 'true');
    } catch (e) {
      console.warn('[App] Failed to persist friendly tour state', e);
    }
  }, []);

  const completeFriendlyTour = useCallback(() => {
    setShowFriendlyTour(false);
    try {
      localStorage.setItem(FRIENDLY_TOUR_COMPLETED_KEY, 'true');
      sessionStorage.setItem(FRIENDLY_TOUR_SESSION_DISMISSED_KEY, 'true');
    } catch (e) {
      console.warn('[App] Failed to persist friendly tour completion state', e);
    }
  }, []);

  // ===== PHASE 5: DAILY PROVING HEALTH CHECK (on app mount) =====
  useEffect(() => {
    const runHealthCheck = async () => {
      try {
        console.log('[App] Phase 5: Daily Proving health check DISABLED for demo generation...');

        // TEMPORARILY DISABLED for demo recording stability.
        return;

        // Initialize Merkle audit log and Ghost system
        const merkleAuditLog = new MerkleAuditLog('./audit-log.jsonl');
        const ghostUser = new GhostUser();

        // Initialize Daily Proving
        const dailyProving = new DailyProving(merkleAuditLog, ghostUser);

        // Run the daily compliance proof
        const certificate = await dailyProving.runDailyProof();

        // Update state with results
        setLastHealthCertificate(certificate);
        setSystemHealthStatus(certificate.systemStatus);

        if (certificate.systemStatus === 'CRITICAL') {
          setIsInLockdown(true);
          console.error('[App] Phase 5: SYSTEM ENTERED LOCKDOWN MODE');
          showNotification(
            '⚠️ CRITICAL: System integrity check failed. Features disabled.',
            'error',
            0 // Persistent notification
          );
        } else {
          setIsInLockdown(false);
          console.log('[App] Phase 5: System health verified. Status: ' + certificate.systemStatus);
          showNotification(
            '✅ Phase 5 Daily Proof: System integrity VERIFIED',
            'success',
            5000
          );
        }
      } catch (error) {
        console.error('[App] Phase 5 health check failed:', error);
        setSystemHealthStatus('DEGRADED');
        showNotification(
          '⚠️ Daily Proving health check encountered an error',
          'warning',
          5000
        );
      }
    };

    // Run health check on app mount
    runHealthCheck();
  }, [showNotification]);

  // ACC Modal Event Listener (Phase 2.2.4)
  useEffect(() => {
    const handleAccRequired = (event: Event) => {
      const customEvent = event as CustomEvent<AccRequiredEventDetail>;
      const request = customEvent.detail;
      accHandlersRef.current = {
        confirm: request.confirm,
        dismiss: request.dismiss,
      };
      setAccToken(request.accToken);
      setAccReason(request.reason);
      setShowAccModal(true);
    };

    window.addEventListener('acc-required', handleAccRequired);
    return () => window.removeEventListener('acc-required', handleAccRequired);
  }, []);

  const handleFriendlyTourNext = useCallback(() => {
    setFriendlyTourStep((prev) => {
      if (prev >= friendlyTourSteps.length - 1) {
        completeFriendlyTour();
        return prev;
      }
      return prev + 1;
    });
  }, [completeFriendlyTour, friendlyTourSteps.length]);

  const handleFriendlyTourBack = useCallback(() => {
    setFriendlyTourStep((prev) => Math.max(0, prev - 1));
  }, []);

  // Once a track is loaded, "Upload a Track" is done: move the coach on instead of leaving it stale.
  useEffect(() => {
    if (appState === AppState.READY && friendlyTourStep === 0) {
      setFriendlyTourStep(1);
    }
  }, [appState, friendlyTourStep]);

  // ACC Modal Handlers (Phase 2.2.4)
  const handleAccConfirm = useCallback(async (response: string) => {
    setAccIsLoading(true);
    try {
      if (!accHandlersRef.current.confirm) {
        throw new Error('No pending confirmation request.');
      }
      await accHandlersRef.current.confirm(response);
      setShowAccModal(false);
      setAccToken(null);
      setAccReason('');
      accHandlersRef.current = { confirm: null, dismiss: null };
    } catch (err) {
      console.error('[App] ACC validation failed:', err);
      throw err;
    } finally {
      setAccIsLoading(false);
    }
  }, []);

  const handleAccDismiss = useCallback(() => {
    // User dismissed the modal. Action is halted.
    // No auto-resume. User must click button again if they want to retry.
    accHandlersRef.current.dismiss?.();
    accHandlersRef.current = { confirm: null, dismiss: null };
    setShowAccModal(false);
    setAccToken(null);
    setAccReason('');
    setAccIsLoading(false);
  }, []);

  // EQ state (lifted from ProcessingPanel for use in EnhancedControlPanel)
  // DESIGN PRINCIPLE: All defaults bias toward inaudibility, not effect
  // - Channel EQ: All gains at 0dB (no processing by default)
  // - Parametric EQ: Disabled by default (completely inaudible)
  const [eqSettings, setEqSettings] = useState<EQSettings>(defaultEqSettings);
  const [dynamicEq, setDynamicEq] = useState<DynamicEQConfig>(defaultDynamicEq);

  // Diagnostics overlay (~ key toggle)
  const { isVisible: showDiagnostics, setIsVisible: setShowDiagnostics } = useDiagnosticsToggle();
  const [showSSC, setShowSSC] = useState(false);
  const [sscScan, setSscScan] = useState<SSCScan | null>(null);

  const buildSSCScan = useCallback(() => {
    const baseScan = audioEngine.getSSCScan();
    const tabs = [
      { id: 'SINGLE', label: MODE_LABELS.SINGLE, active: activeMode === 'SINGLE', confidenceLevel: 'certain' as const },
      { id: 'MULTI', label: MODE_LABELS.MULTI, active: activeMode === 'MULTI', confidenceLevel: 'certain' as const },
      { id: 'AI_STUDIO', label: MODE_LABELS.AI_STUDIO, active: activeMode === 'AI_STUDIO', confidenceLevel: 'certain' as const },
      { id: 'VIDEO', label: MODE_LABELS.VIDEO, active: activeMode === 'VIDEO', confidenceLevel: 'certain' as const },
    ];
    const activeLabel = tabs.find((tab) => tab.active)?.label || activeMode;
    const scan: SSCScan = {
      ...baseScan,
      ui: {
        activeMode: activeLabel,
        tabs,
      },
    };
    setSscScan(scan);
    return scan;
  }, [activeMode]);

  const handleOpenSSC = useCallback(() => {
    buildSSCScan();
    setShowSSC(true);
  }, [buildSSCScan]);

  const handleRefreshSSC = useCallback(() => {
    buildSSCScan();
  }, [buildSSCScan]);

  const handleCloseSSC = useCallback(() => {
    setShowSSC(false);
  }, []);

  useEffect(() => {
    if (!showSSC) return;
    buildSSCScan();
  }, [showSSC, activeMode, buildSSCScan]);

  useEffect(() => {
    audioEngine.setEngineMode(engineMode);
  }, [engineMode]);

  useEffect(() => {
    try {
      localStorage.setItem(ENGINE_MODE_KEY, engineMode);
    } catch (e) {
      console.warn('[App] Failed to persist engine mode', e);
    }
  }, [engineMode]);

  useEffect(() => {
    try {
      localStorage.setItem(ACC_POLICY_TEMPLATE_KEY, accPolicyTemplate);
    } catch (e) {
      console.warn('[App] Failed to persist ACC policy template', e);
    }
  }, [accPolicyTemplate]);

  useEffect(() => {
    capabilityAuthority.revokeAll();
    const preset = createCreativeMixingPreset('com.echo-sound-lab.app', 14400000, accPolicyTemplate);
    preset.grants.forEach((grant) => capabilityAuthority.grant(grant));
  }, [accPolicyTemplate]);

  useEffect(() => {
    const isFriendlyStudioSurface = engineMode === 'FRIENDLY' && activeMode === 'SINGLE';
    if (!isFriendlyStudioSurface) {
      setShowFriendlyTour(false);
      friendlyTourStartedRef.current = false;
      return;
    }
    // Start once per visit to the studio. Previously this re-ran on every appState change,
    // which reset the coach to step 1 and re-opened it after each upload/process.
    if (friendlyTourStartedRef.current) return;
    try {
      const dismissedThisSession = sessionStorage.getItem(FRIENDLY_TOUR_SESSION_DISMISSED_KEY) === 'true';
      if (!dismissedThisSession) {
        friendlyTourStartedRef.current = true;
        setFriendlyTourStep(0);
        setShowFriendlyTour(true);
      }
    } catch (e) {
      console.warn('[App] Failed to read friendly tour state', e);
    }
  }, [engineMode, activeMode]);

  // Floating buttons and badges slide out of the way while the page scrolls, and come back when it stops.
  useEffect(() => {
    let timer: number | undefined;
    const onScroll = () => {
      document.body.classList.add('esl-scrolling');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => document.body.classList.remove('esl-scrolling'), 900);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('touchmove', onScroll, { passive: true });
    window.addEventListener('wheel', onScroll, { passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions);
      window.removeEventListener('touchmove', onScroll);
      window.removeEventListener('wheel', onScroll);
      window.clearTimeout(timer);
      document.body.classList.remove('esl-scrolling');
    };
  }, []);

  const handleReplayFriendlyTour = useCallback(() => {
    try {
      localStorage.removeItem(FRIENDLY_TOUR_COMPLETED_KEY);
      sessionStorage.removeItem(FRIENDLY_TOUR_SESSION_DISMISSED_KEY);
    } catch (e) {
      console.warn('[App] Failed to reset friendly tour state', e);
    }
    setFriendlyTourStep(0);
    setShowFriendlyTour(true);
  }, []);

  // Session autosave - check for existing session on mount
  useEffect(() => {
    let isMounted = true;

    (async () => {
      const savedSession = await sessionManager.init();
      if (!isMounted) return;
      if (savedSession && savedSession.fileName) {
        setPendingSession(savedSession);
        setLastImportedSessionSummary(buildImportedSessionSummary(savedSession));
        setShowRestoreDialog(true);
      }
    })();

    sessionManager.startAutosave();
    return () => {
      isMounted = false;
      sessionManager.stopAutosave();
    };
  }, []);

  // Language change listener - force re-render when language changes
  useEffect(() => {
    const handleLanguageChange = () => {
      forceUpdate({});
    };
    window.addEventListener('languageChanged', handleLanguageChange);
    return () => window.removeEventListener('languageChanged', handleLanguageChange);
  }, []);

  // Keyboard shortcuts for media player controls
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (appState !== AppState.READY) return;

      // Ignore if user is typing in an input/textarea
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      // Undo: Cmd+Z (no shift)
      if (e.metaKey && !e.shiftKey && e.key === 'z') {
        e.preventDefault();
        const entry = historyManager.undo();
        if (entry) void historyRestoreRef.current(entry);
        return;
      }

      // Redo: Cmd+Shift+Z
      if (e.metaKey && e.shiftKey && e.key === 'z') {
        e.preventDefault();
        const entry = historyManager.redo();
        if (entry) void historyRestoreRef.current(entry);
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) {
          audioEngine.skipForward(10); // Shift+→ = +10s
        } else {
          audioEngine.skipForward(5); // → = +5s
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) {
          audioEngine.skipBackward(10); // Shift+← = -10s
        } else {
          audioEngine.skipBackward(5); // ← = -5s
        }
      } else if (e.key === ' ' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleTogglePlayback(); // Spacebar = play/pause
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [appState, isPlaying]);

  // Update session on config/state changes
  useEffect(() => {
    if (appState === AppState.READY) {
      sessionManager.updateSession({
        fileName: currentFileName,
        config: currentConfig,
        isAbComparing,
        playheadSeconds: currentPlayheadSeconds,
        appliedSuggestionIds,
        echoReportSummary: echoReport?.summary || null,
        activeMode,
        revisionLog,
      });
    }
  }, [currentConfig, isAbComparing, currentPlayheadSeconds, appliedSuggestionIds, echoReport, activeMode, appState, currentFileName, revisionLog]);

  // Helper to run steps with delay for visualization
  const runWithSteps = async (steps: string[], operation: () => Promise<void>) => {
    // 1. Pause Playback to prevent CPU contention/muffled audio
    const wasPlaying = isPlaying;
    if (wasPlaying) {
      handleTogglePlayback(); 
    }

    setProcessingSteps(steps);
    setCurrentStepIndex(0);
    setShowProcessingOverlay(true);

    try {
      // Simulate step progression for UX
      for (let i = 0; i < steps.length - 1; i++) {
        setCurrentStepIndex(i);
        await new Promise(resolve => setTimeout(resolve, 600)); // Minimum visible time per step
      }
      
      // Perform actual operation (this might take time)
      await operation();
      
      // Final step
      setCurrentStepIndex(steps.length - 1);
      await new Promise(resolve => setTimeout(resolve, 800));

    } finally {
      setShowProcessingOverlay(false);
      // Resume playback if it was playing
      if (wasPlaying) {
        handleTogglePlayback();
      }
    }
  };

  const buildSuggestionsFromActions = useCallback((actions: ProcessingAction[]): Suggestion[] => {
    const getParamValue = (params: any[] | undefined, name: string, fallback?: number) => {
      if (!Array.isArray(params)) return fallback;
      const param = params.find(p => p?.name === name);
      return param?.value ?? fallback;
    };

    return actions.map(action => ({
      id: action.id,
      category: action.category || action.type,
      description: action.description,
      isSelected: !!action.isSelected,
      parameters: {
        eq: action.bands || [],
        compression: action.type === 'Compression'
          ? {
              threshold: getParamValue(action.params, 'threshold', -12),
              ratio: getParamValue(action.params, 'ratio', 2),
              attack: getParamValue(action.params, 'attack', 0.02),
              release: getParamValue(action.params, 'release', 0.15)
            }
          : undefined,
        limiter: action.type === 'Limiter'
          ? {
              threshold: getParamValue(action.params, 'threshold', -1),
              release: getParamValue(action.params, 'release', 0.1)
            }
          : undefined,
        inputTrimDb: getParamValue(action.params, 'inputGain', undefined)
      }
    }));
  }, []);

  const buildLegendaryWeightAction = useCallback((
    metrics: AudioMetrics,
    mode: PreservationMode
  ): ProcessingAction => {
    const transientSharpness = metrics.advancedMetrics?.transientSharpness ?? 60;
    const spectral = metrics.spectralBalance;
    const lowEnergy = (spectral?.low ?? 0) + (spectral?.lowMid ?? 0);
    const lowBias = Math.max(0, Math.min(1, (lowEnergy - 0.25) / 0.25));

    const baseAmount = mode === 'preserve' ? 0.055 : mode === 'balanced' ? 0.075 : 0.095;
    const transientGuard = transientSharpness > 70 ? 0.9 : 1.0;
    const amount = Math.max(0.03, Math.min(0.14, (baseAmount + lowBias * 0.02) * transientGuard));

    const baseMix = mode === 'preserve' ? 0.22 : mode === 'balanced' ? 0.27 : 0.32;
    const mix = Math.max(0.16, Math.min(0.38, baseMix + lowBias * 0.03));
    const analogFloor = mode === 'preserve' ? 0.06 : mode === 'balanced' ? 0.09 : 0.12;

    return {
      id: `legendary-weight-${Date.now()}`,
      label: 'Legendary Weight',
      description: 'Adds subtle even-order harmonics for low-end weight and mid warmth while preserving punch.',
      type: 'Saturation',
      category: 'Warmth',
      isSelected: true,
      isApplied: false,
      isEnabled: true,
      refinementType: 'parameters',
      params: [
        { name: 'type', value: 'tube', type: 'enum', enumOptions: ['tube'], enabledByDefault: true },
        { name: 'amount', value: Number(amount.toFixed(3)), min: 0, max: 0.2, step: 0.005, type: 'number', enabledByDefault: true },
        { name: 'mix', value: Number(mix.toFixed(3)), min: 0, max: 1, step: 0.01, type: 'number', enabledByDefault: true },
        { name: 'analogFloor', value: Number(analogFloor.toFixed(3)), min: 0, max: 0.2, step: 0.005, type: 'number', enabledByDefault: true },
      ],
      diagnostic: {
        metric: 'Legendary Weight',
        currentValue: transientSharpness,
        targetValue: 65,
        severity: 'info',
      },
    };
  }, []);

  const withLegendaryWeight = useCallback((
    actions: ProcessingAction[],
    metrics: AudioMetrics,
    mode: PreservationMode
  ): ProcessingAction[] => {
    const filtered = actions.filter((action) => action.type !== 'Saturation');
    return [...filtered, buildLegendaryWeightAction(metrics, mode)];
  }, [buildLegendaryWeightAction]);

  // Handle restore session
  const handleRestoreSession = () => {
    if (pendingSession) {
      setCurrentFileName(pendingSession.fileName);
      setCurrentConfig(pendingSession.config);
      setIsAbComparing(pendingSession.isAbComparing);
      setCurrentPlayheadSeconds(pendingSession.playheadSeconds);
      setAppliedSuggestionIds(pendingSession.appliedSuggestionIds);
      setActiveMode(pendingSession.activeMode);
      setRevisionLog(pendingSession.revisionLog || []);
      // For MULTI mode, set app state to READY so MultiStemWorkspace displays
      // For SINGLE mode, keep IDLE so user sees upload screen
      if (pendingSession.activeMode === 'MULTI') {
        setAppState(AppState.READY);
      }
      // Note: We can't restore the actual audio file, user needs to re-upload
      setGeneratedStems(null);
      setReferenceTrack(null);
      setReferenceSignature(null);
      setCurrentSignature(null);
      setLastImportedStemBundleSummary(null);
      setShowRestoreDialog(false);
      setPendingSession(null);
    }
  };

  // Handle dismiss restore
  const handleDismissRestore = async () => {
    await sessionManager.clearSession();
    setShowRestoreDialog(false);
    setPendingSession(null);
    setGeneratedStems(null);
    setReferenceTrack(null);
    setReferenceSignature(null);
    setCurrentSignature(null);
    setLastImportedStemBundleSummary(null);
    setLastImportedSessionSummary(null);
  };

  const startAplSession = () => {
    if (!FEATURE_FLAGS.APL_ENABLED) return;
    const analyser = audioEngine.getAnalyserNode?.();
    const durationSec = audioEngine.getDuration();
    if (!analyser || !durationSec) return;
    audioPerceptionLayer.start({
      analyser,
      sampleRate: audioEngine.getSampleRate(),
      sourceId: currentFileName || 'unknown',
      sourceType: 'file',
      durationSec,
    }, {
      devLogging: FEATURE_FLAGS.APL_LOG_ENABLED,
    });
  };

  const pauseAplSessionRef = useRef<() => void>(() => {});
  const pauseAplSession = () => {
    if (!FEATURE_FLAGS.APL_ENABLED) return;
    audioPerceptionLayer.pause();
  };
  pauseAplSessionRef.current = pauseAplSession;

  const stopAplSession = () => {
    if (!FEATURE_FLAGS.APL_ENABLED) return;
    audioPerceptionLayer.stop();
  };

  const importStemBundleFromFiles = async (files: File[]) => {
    const imported = classifySessionFiles(files);
    const audioTracks = imported.tracks;
    const stemTracks = imported.referenceFile
      ? audioTracks.filter((track) => track.file !== imported.referenceFile)
      : audioTracks;
    const activeTracks = stemTracks.length > 0 ? stemTracks : audioTracks;
    if (activeTracks.length === 0) {
      showNotification('No usable audio files were detected in that folder.', 'error', 3000);
      return false;
    }

    setAppState(AppState.LOADING);
    setIsBooting(true);
    setTimelineDispatchError(null);

    try {
      const stems: Stem[] = [];
      for (let index = 0; index < activeTracks.length; index += 1) {
        const track = activeTracks[index];
        const buffer = await audioEngine.decodeFile(track.file as File);
        stems.push({
          id: `imported-stem-${Date.now()}-${index}`,
          name: track.displayName,
          type: track.stemType,
          buffer,
          metrics: audioEngine.analyzeStaticMetrics(buffer),
          config: {},
        });
      }

      setGeneratedStems(stems);
      setLastImportedStemBundleSummary({
        rootName: imported.packageGraph.rootName,
        sourceApp: imported.sourceApp,
        audioFileCount: imported.summary.audioFileCount,
        beatCount: imported.summary.beatCount,
        vocalCount: imported.summary.vocalCount,
        referenceCount: imported.summary.referenceCount,
        warnings: imported.warnings,
      });
      setLastImportedSessionSummary(null);
      setCurrentFileName(imported.packageGraph.rootName || activeTracks[0]?.displayName || 'Imported stems');
      setCurrentConfig({});
      setIsAbComparing(false);
      setAppliedSuggestionIds([]);
      setEchoReport(null);
      setEchoReportStatus('idle');
      setShadowTelemetry(null);
      setLatestEngineVerdict(null);
      setLatestEngineVerdictReason(null);
      setReferenceTrack(null);
      setReferenceSignature(null);
      setCurrentSignature(null);
      setOriginalBuffer(null);
      setHasAppliedChanges(false);
      setRevisionLog([]);
      setActiveMode('MULTI');

      if (imported.referenceFile) {
        try {
          const referenceBuffer = await audioEngine.decodeFile(imported.referenceFile as File);
          const referenceMetrics = audioEngine.analyzeStaticMetrics(referenceBuffer);
          const referenceSignature = await mixAnalysisService.extractMixSignature(referenceBuffer);
          setReferenceTrack({
            id: `imported-reference-${Date.now()}`,
            name: imported.referenceFile.name,
            buffer: referenceBuffer,
            metrics: referenceMetrics,
            signature: referenceSignature,
          });
          setReferenceSignature(referenceSignature);
        } catch (referenceError) {
          console.warn('[App] Reference decode failed during multi-file import', referenceError);
          showNotification('Reference track could not be decoded, but the stem set was imported.', 'info', 3200);
        }
      }

      setAppState(AppState.READY);
      const summaryParts = [
        `${stems.length} audio file${stems.length === 1 ? '' : 's'}`,
        imported.referenceFile ? 'reference included' : null,
        imported.sourceApp !== 'unknown' ? imported.sourceApp : null,
      ].filter(Boolean);
      showNotification(`Imported ${summaryParts.join(' · ')} into Multi-Stem Workspace.`, 'success', 4200);
      return true;
    } catch (error) {
      console.error('[App] Failed to import multi-file stem bundle', error);
      setAppState(AppState.IDLE);
      showNotification('Could not decode every file in that folder. Try a cleaner session export.', 'error', 4500);
      return false;
    }
  };

  // Phase 3: APL Executor Handlers
  /**
   * Get execution context for gated routing
   * Context includes session info needed for AA Work Order binding
   */
  // Disabled: APLExecutor temporarily disabled
  // const getExecutionContext = (): ExecutionContext => {
  //   return {
  //     id: `session_${currentFileName || 'unknown'}`,
  //     hash: `hash_${Date.now()}`, // In production, this would be the source hash
  //     trackId: currentFileName || 'unknown',
  //     fileName: currentFileName,
  //     appState
  //   };
  // };

  /**
   * Path A: Direct Execution (High Speed)
   * Called from ExecutionService via event bridge
   */
  const handleAplApplyDirect = useCallback(async (proposalId: string) => {
    if (!executionService) {
      showNotification('Studio execution service is still initializing.', 'info', 2400);
      return;
    }
    const proposal = aplProposals.find(p => p.proposalId === proposalId);
    if (!proposal) return;

    console.log('[APL] Direct execution handler invoked:', proposalId);
    showNotification(`Executing ${proposal.action.type}...`, 'info');

    try {
      const result = await executionService.executeDirectly(proposal);
      if (result.success) {
        setAplProposals(prev => prev.filter(p => p.proposalId !== proposalId));
        showNotification(`Executed in ${result.executionTime}ms`, 'success', 3000);
      } else {
        showNotification(`Execution failed: ${result.error}`, 'error', 3000);
      }
    } catch (error) {
      showNotification(`Error: ${error instanceof Error ? error.message : 'Unknown'}`, 'error', 3000);
    }
  }, [aplProposals, executionService, showNotification]);

  /**
   * Path B: Gated Execution (High Security)
   * Called from ExecutionService after FSM EXECUTED
   */
  const handleAplAuthorizeGated = useCallback(async (proposalId: string) => {
    if (!executionService) {
      showNotification('Studio execution service is still initializing.', 'info', 2400);
      return;
    }
    const proposal = aplProposals.find(p => p.proposalId === proposalId);
    if (!proposal) return;

    console.log('[APL] Gated execution handler invoked:', proposalId);
    showNotification('Executing gated proposal...', 'info');

    try {
      const result = await executionService.executeGated(proposal);
      if (result.success) {
        setAplProposals(prev => prev.filter(p => p.proposalId !== proposalId));
        showNotification(`Gated execution completed in ${result.executionTime}ms`, 'success', 3000);
      } else {
        showNotification(`Gated execution failed: ${result.error}`, 'error', 3000);
      }
    } catch (error) {
      showNotification(`Error: ${error instanceof Error ? error.message : 'Unknown'}`, 'error', 3000);
    }
  }, [aplProposals, executionService, showNotification]);

  // NOTE: APL proposals are now loaded in handleFileUpload using real spectral analysis
  // Mock proposal fallback is still used if analysis fails

  const updateAlbumCohesion = useCallback((tracks: CohesionTrackReport[]) => {
    if (tracks.length < 2) {
      setBatchState(prev => ({
        ...prev,
        profile: null,
        isBatching: false,
      }));
      return;
    }

    try {
      const profile = CohesionEngine.generateProfile(tracks, { name: 'Current Album DNA' });
      setBatchState(prev => ({
        ...prev,
        profile,
      }));
    } catch (error) {
      console.warn('[Cohesion] Failed to generate profile:', error);
    }
  }, []);

  const registerTrackForAlbum = useCallback((nextTrack: CohesionTrackReport) => {
    setCohesionTracks(prev => {
      const withoutDuplicate = prev.filter(track => track.trackName !== nextTrack.trackName);
      const next = [...withoutDuplicate, nextTrack];
      updateAlbumCohesion(next);
      return next;
    });
  }, [updateAlbumCohesion]);

  const handleHarmonizeAlbum = useCallback(() => {
    if (!batchState.profile || cohesionTracks.length < 2) {
      showNotification('Add at least 2 tracks to build an Album DNA profile.', 'info', 2500);
      return;
    }

    const plan = batchMasterService.buildHarmonizePlan(cohesionTracks, batchState.profile, preservationMode);
    setBatchState(prev => ({
      ...prev,
      isBatching: false,
      progress: plan.directives.reduce<Record<string, 'queued' | 'analyzing' | 'applying' | 'done' | 'failed'>>((acc, directive) => {
        acc[directive.trackId] = 'queued';
        return acc;
      }, {}),
    }));
    showNotification(`Harmonize plan ready for ${plan.directives.length} track(s).`, 'success', 2800);
    console.log('[Cohesion] Harmonize plan generated:', plan);
  }, [batchState.profile, cohesionTracks, preservationMode, showNotification]);

  // File upload handler
  const handleUploadedFiles = async (files: File[], clearInput = () => {}) => {
    if (files.length === 0) return;

    const sessionJsonFile = files.find((candidate) => /\.(esl-(?:session|recovery)\.json|json)$/i.test(candidate.name));
    if (sessionJsonFile) {
      const envelope = await sessionManager.importSessionEnvelope(sessionJsonFile);
      if (envelope) {
        setPendingSession(envelope.session);
        setLastImportedSessionSummary(buildImportedSessionSummary(envelope.session));
        setLastImportedStemBundleSummary(null);
        setGeneratedStems(null);
        setShowRestoreDialog(true);
        setAppState(AppState.IDLE);
        showNotification('Session package imported. Restore it to rehydrate the workspace.', 'success', 3500);
      } else {
        showNotification('That JSON file was not a recognized ESL session package.', 'error', 3500);
      }
      clearInput();
      return;
    }

    if (files.length > 1) {
      const audioFiles = files.filter((file) => file.type.startsWith('audio/') || /\.(wav|wave|mp3|m4a|aac|flac|aiff|aif|ogg|caf|alac)$/i.test(file.name));
      if (audioFiles.length > 1) {
        const importedBundle = classifySessionFiles(audioFiles);
        if (isLikelyStemBundle(audioFiles, importedBundle)) {
          await importStemBundleFromFiles(files);
        } else {
          setAlbumFiles(audioFiles);
        }
        clearInput();
        return;
      }
    }

    const file = files[0];

    if (snapshotABActive) {
      handleClearSnapshotAB();
    }
    stopAplSession();
    setGeneratedStems(null);
    setLastImportedStemBundleSummary(null);

    // Clear previous proposals before analyzing new file
    setAplProposals([]);
    setAplDataSource('real');
    setAplDataSourceReason(null);

    // Check file size upfront - CRITICAL for Google AI Studio
    const fileSizeMB = file.size / (1024 * 1024);
    console.log(`File selected: ${file.name}, Size: ${fileSizeMB.toFixed(2)}MB`);

    // Warn for very large files
    if (fileSizeMB > 50 && !showPackEntry) {
      alert(`File is quite large (${fileSizeMB.toFixed(1)}MB). Processing may take some time.`);
    }

    setAppState(AppState.LOADING);
    setIsBooting(true);
    setCurrentFileName(file.name);

    // Show loading immediately
    const loadPromise = runSafeAsync(async () => {
      console.log('[1] Starting audio load...');
      const startTime = Date.now();

      // NEW: Decode audio for Listening Pass analysis (Phase 2)
      let listeningPassResult: any = null;
      if (FEATURE_FLAGS.LISTENING_PASS_ENABLED) {
        try {
          const arrayBuffer = await file.arrayBuffer();
          const audioContext = new AudioContext();
          const decodedBuffer = await audioContext.decodeAudioData(arrayBuffer);

          // Call Listening Pass Service
          listeningPassResult = await listeningPassService.analyzeAudio({
            audioBuffer: decodedBuffer,
            sampleRate: decodedBuffer.sampleRate,
            duration: decodedBuffer.duration,
            metadata: {
              genre: undefined,
              bpm: undefined,
            },
            mode: 'friendly',
          });

          // Store in state for UI rendering (Phase 4)
          setListeningPassData(listeningPassResult.listening_pass);

          // Dev-only logging (guarded by flag)
          if (FEATURE_FLAGS.LISTENING_PASS_LOG_ENABLED) {
            console.log('[Listening Pass Result]', listeningPassResult);
            const timingMs = Date.now() - startTime;
            console.log(`[Listening Pass Timing] ${timingMs}ms`);
          }
        } catch (error) {
          console.error('[Listening Pass Error]', error);
          // Fail gracefully: continue without analysis
          setListeningPassData(null);
        }
      }

      // NEW: Local Reasoning (Phase 3) - No AI needed
      if (FEATURE_FLAGS.LISTENING_PASS_ENABLED && listeningPassResult && FEATURE_FLAGS.LLM_REASONING_ENABLED) {
        try {
          // Use simple rule-based guidance instead of AI
          const llmResult = {
            guidance_text: listeningPassResult.listening_pass.priority_summary?.dominant_tokens?.length > 0
              ? `Detected ${listeningPassResult.listening_pass.priority_summary.dominant_tokens.length} area(s) for improvement`
              : 'No listener concerns detected. Your mix is in great shape.',
            processing: {}
          };

          // Store guidance
          setLLMGuidance(llmResult);

          // Dev logging
          if (FEATURE_FLAGS.LISTENING_PASS_LOG_ENABLED) {
            console.log('[LLM Guidance]', llmResult);
          }
        } catch (error) {
          console.error('[LLM Reasoning Error]', error);
          // Fail gracefully: continue without LLM guidance
          if (FEATURE_FLAGS.LLM_FALLBACK_ON_ERROR) {
            // Use Listening Pass data only
            setLLMGuidance(null);
          } else {
            // Show error
            console.warn('[LLM] Reasoning failed and fallback disabled');
          }
        }
      }

      // Load audio file - this is the slow part for large files
      const buffer = await audioEngine.loadFile(file);
      console.log(`[2] Audio loaded in ${Date.now() - startTime}ms`);

      // Quick metrics calculation (very fast)
      const metricsStart = Date.now();
      const metrics = mixAnalysisService.analyzeStaticMetrics(buffer);
      console.log(`[3] Metrics calculated in ${Date.now() - metricsStart}ms`);

      const signatureStart = Date.now();
      const signature = await mixAnalysisService.extractMixSignature(buffer);
      setCurrentSignature(signature);
      console.log(`[3b] Mix signature extracted in ${Date.now() - signatureStart}ms`);

      // Quick LUFS estimation (RMS now in dB, add offset for LUFS)
      const estimatedLUFS = metrics.rms + 3;
      metrics.lufs = {
        integrated: estimatedLUFS,
        shortTerm: estimatedLUFS,
        momentary: estimatedLUFS,
        loudnessRange: metrics.crestFactor,
        truePeak: metrics.peak // Already in dBFS from analyzeStaticMetrics
      };

      setOriginalMetrics(metrics);
      setProcessedMetrics(null); // Don't set processed until actual processing happens
      setOriginalBuffer(buffer); // Store pristine original for A/B and reprocessing
      setIsTimelinePlaying(false);
      try {
        await initializeTimelineBranchRegistry(createTimelineStateFromAudioBuffer(buffer as AudioBufferLike));
      } catch (timelineInitError) {
        console.error('[Timeline] Failed to rebuild timeline from uploaded audio:', timelineInitError);
        setTimelineDispatchError(`Failed to initialize timeline for ${file.name}`);
      }
      setHasAppliedChanges(false); // Reset on new file
      setShadowTelemetry(null);
      setLatestEngineVerdict(null);
      setLatestEngineVerdictReason(null);
      setCurrentSignature(signature);
      setCurrentConfig({});
      hasUserInitiatedProcessingRef.current = false;
      setEqSettings(defaultEqSettings);
      setDynamicEq(defaultDynamicEq);

      if (addNextUploadToAlbum) {
        const trackReport = deriveCohesionTrackReportFromMetrics(
          `track-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file.name.replace(/\.[^/.]+$/, ''),
          metrics,
          shadowTelemetry?.humanIntentIndex
        );
        registerTrackForAlbum(trackReport);
      }

      // Reset analysis state on new file upload
      setListeningPassData(null);
      setLLMGuidance(null);

      // NEW: Add to history
      historyManager.addEntry('upload', `Loaded ${file.name}`, {}, metrics);

      // Show UI with placeholder - user can manually request AI analysis
      setAnalysisResult({
        metrics,
        suggestions: [],
        genrePrediction: 'Ready for Analysis',
        frequencyData: [],
        mixReadiness: 'in_progress'
      });

      // DAY 3: Run real APL analysis (spectral analysis → proposals)
      const aplStart = Date.now();
      try {
        console.log('[APL] Starting spectral analysis...');
        const aplResult = await aplAnalysisService.analyzeFile({
          file,
          trackId: `track_${Date.now()}`,
          trackName: file.name.replace(/\.[^/.]+$/, ''),
          sessionId: `session_${Date.now()}`
        });

        if (aplResult.success && aplResult.proposals.length > 0) {
          console.log(`[APL] Analysis complete in ${Date.now() - aplStart}ms. Generated ${aplResult.proposals.length} proposal(s).`);
          setAplProposals(aplResult.proposals);
          setAplDataSource('real');
          setAplDataSourceReason(null);
          console.log('[APL] Proposals:', aplResult.proposals);
        } else {
          console.log(`[APL] No proposals generated (or analysis failed). Using mock proposals for demonstration.`);
          const mockProposals = generateMockProposals();
          setAplProposals(mockProposals);
          setAplDataSource('demo');
          setAplDataSourceReason('The spectral analysis pipeline returned no actionable proposals, so the feed switched to mock proposal cards for preview only.');
        }
      } catch (aplError) {
        console.error('[APL] Analysis failed, falling back to mock proposals:', aplError);
        const mockProposals = generateMockProposals();
        setAplProposals(mockProposals);
        setAplDataSource('demo');
        setAplDataSourceReason('Real spectral analysis failed during upload. The feed is showing demo proposals and should not be treated as live engine output.');
      }

      setAppState(AppState.READY);

      // Non-blocking: auto genre detection + vocal analysis pipeline
      // Genre runs first (fast), then full 6-service vocal analysis
      setVocalAnalysisResult(null);
      setVocalAnalysisApplied(false);
      setDetectedGenre(null);
      void (async () => {
        try {
          // Step 1: auto-detect genre from audio features (~50ms)
          const { GenreDetector } = await import('./services/genreDetector');
          const genreResult = GenreDetector.detect(buffer);
          setDetectedGenre(genreResult.genre);
          console.log(`[GenreDetector] ${genreResult.genre} (${Math.round(genreResult.confidence * 100)}% conf, ${genreResult.bpm.toFixed(0)} BPM)`);

          // Step 2: full vocal analysis with detected genre (~200-500ms)
          const { runVocalAnalysisPipeline } = await import('./services/vocal/vocalAnalysisPipeline');
          const analysis = await runVocalAnalysisPipeline(buffer, genreResult.genre);
          setVocalAnalysisResult(analysis);

          // Step 3: keep the suggested vocal chain as a suggestion. It used to be applied to playback on
          // upload (EQ, reverb, delay and up to 70% pitch correction), so "your original" played processed
          // before you picked anything, and that sound was never in the export. The Voice Intel card applies it.
          if (analysis.config && Object.keys(analysis.config).length > 0) {
            console.log('[VocalPipeline] Suggested vocal chain ready:', analysis.summary);
          }
        } catch (_err) {
          // Non-fatal
        }
      })();

      // DON'T auto-load AI recommendations - let user request them manually
      // This prevents timeout in Google AI Studio environment
      setAddNextUploadToAlbum(false);
      return true;
    });

    // Prevent infinite "Analyzing Audio" hang if runSafeAsync swallows an error
    loadPromise.then((result) => {
      if (!result) {
        setAppState(AppState.IDLE);
        setTimelineDispatchError("Audio analysis encountered an error and could not complete. Please check the file format or try another file.");
      }
    }).catch((err) => {
      console.error("Fatal error in loadPromise chain:", err);
      setAppState(AppState.IDLE);
      setTimelineDispatchError("A critical error occurred during analysis.");
    });
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    return handleUploadedFiles(Array.from(input.files ?? []), () => { input.value = ''; });
  };

  // Request AI Analysis manually
  const handleRequestAIAnalysis = async (
    options: { autoSelectAll?: boolean } = {}
  ): Promise<ProcessingAction[]> => {
    if (!analysisResult || !originalMetrics || !currentFileName) return [];

    const analysisRunId = ++analysisRunIdRef.current;
    setShadowTelemetry(null);
    setLatestEngineVerdict(null);
    setLatestEngineVerdictReason(null);

    setAnalysisResult((prev: any) => ({
      ...prev,
      genrePrediction: 'Analyzing...',
      suggestions: []
    }));

    try {
      // NEW: Use advanced analyzer with buffer for professional diagnostics
      const { generateProcessingActions, analyzeAudioBuffer } = await import('./services/masteringAnalyzer')
        .then(m => ({
          generateProcessingActions: m.generateProcessingActions,
          analyzeAudioBuffer: m.analyzeAudioBuffer
        }));

      // NEW: Run advanced analysis (populates advancedMetrics from buffer)
      if (originalBuffer) {
        try {
          const advancedReport = analyzeAudioBuffer(originalBuffer, originalMetrics);
          if (analysisRunId !== analysisRunIdRef.current) {
            return [];
          }
          console.log('[ANALYSIS] Advanced report generated:', {
            actionCount: advancedReport.recommended_actions.length,
            issues: advancedReport.explanation,
            score: advancedReport.score?.total
          });
          setShadowTelemetry({
            analysisRunId,
            classicalScore: advancedReport.score?.total,
            quantumScore: advancedReport.quantumScore,
            shadowDelta: advancedReport.shadowDelta,
            quantumConfidence: advancedReport.quantumConfidence,
            humanIntentIndex: advancedReport.humanIntentIndex,
            intentCoreActive: advancedReport.intentCoreActive
          });
        } catch (advError) {
          console.warn('[ANALYSIS] Advanced analysis had partial failure, continuing:', advError);
        }
      }

      // Generate actions from enriched metrics
      const generatedActions = generateProcessingActions(originalMetrics);
      const actions = options.autoSelectAll
        ? generatedActions.map(action => ({ ...action, isSelected: true }))
        : generatedActions;

      // Genre info from analysis
      const genre = 'Professional';

      // NEW: Convert actions to suggestions for backward compatibility with UI
      const suggestions = buildSuggestionsFromActions(actions);

      setAnalysisResult((prev: any) => ({
        ...prev,
        suggestions,
        actions, // NEW: Store actions for pipeline use
        genrePrediction: genre
      }));
      return actions;
    } catch (error) {
      console.error('AI recommendations failed:', error);
      setAnalysisResult((prev: any) => ({
        ...prev,
        genrePrediction: 'Analysis Failed',
        suggestions: [],
        actions: []
      }));
      return [];
    }
  };

  // Handle reference track upload
  const handleReferenceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsLoadingReference(true);

    try {
      // Decode the reference audio file
      const arrayBuffer = await file.arrayBuffer();
      const audioContext = new AudioContext();
      const buffer = await audioContext.decodeAudioData(arrayBuffer);

      // Analyze reference track metrics
      const metrics = mixAnalysisService.analyzeStaticMetrics(buffer);

      // Extract mix signature for comparison
      const signature = await mixAnalysisService.extractMixSignature(buffer);

      // Create reference track object
      const refTrack: ReferenceTrack = {
        id: `ref-${Date.now()}`,
        name: file.name,
        buffer,
        metrics,
        signature
      };

      setReferenceTrack(refTrack);
      setReferenceSignature(signature);

      console.log('[Reference] Loaded reference track:', file.name);
      console.log('[Reference] Metrics:', metrics);
      console.log('[Reference] Signature:', signature);

      // Add to history
      historyManager.addEntry('upload', `Loaded reference: ${file.name}`, {}, metrics);
    } catch (error) {
      console.error('Failed to load reference track:', error);
      alert('Failed to load reference track. Please try a different audio file.');
    } finally {
      setIsLoadingReference(false);
    }
  };

  // Clear reference track
  const handleClearReference = () => {
    setReferenceTrack(null);
    setReferenceSignature(null);
  };

  // Toggle AI recommendation selection
  const handleToggleSuggestion = (id: string) => {
    setAnalysisResult((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        // NEW: Toggle in both suggestions (UI) and actions (pipeline)
        suggestions: prev.suggestions.map((s: Suggestion) =>
          s.id === id ? { ...s, isSelected: !s.isSelected } : s
        ),
        actions: (prev.actions || []).map((a: ProcessingAction) =>
          a.id === id ? { ...a, isSelected: !a.isSelected } : a
        )
      };
    });
  };

  // Remove a single applied suggestion and re-render
  const handleRemoveAppliedSuggestion = async (suggestionId: string): Promise<void> => {
    if (!analysisResult || !originalMetrics || !originalBuffer) return;
    const verdictRunId = beginVerdictRun();

    await runWithSteps([
      'Removing Processor',
      'Reconfiguring DSP Chain',
      'Rendering Updated Audio',
      'Analyzing Output'
    ], async () => {
      try {
        // Remove from applied list
        const newAppliedIds = appliedSuggestionIds.filter(id => id !== suggestionId);

        // If no suggestions left, revert to original
        if (newAppliedIds.length === 0) {
          audioEngine.setBuffer(originalBuffer);
          audioEngine.resetToOriginal();
          setAppliedSuggestionIds([]);
          setProcessedMetrics(null); // No processed audio when no processing applied
          setCurrentConfig({});
          showNotification('Reverted to original audio', 'info', 2000);
          return;
        }

        // NEW: Get remaining actions and reprocess from original
        const remainingActions = (analysisResult.actions || []).filter((a: ProcessingAction) =>
          newAppliedIds.includes(a.id) && a.isEnabled
        );

        console.log('[REMOVE SUGGESTION] Reprocessing from original with', remainingActions.length, 'remaining actions');

        // NEW: Load original buffer and reprocess
        await audioProcessingPipeline.loadAudio(originalBuffer);
        const result = await audioProcessingPipeline.reprocessAudio(remainingActions, { preservationMode });
        const newMetrics = result.metrics;

        if (result.preservation.blocked) {
          const humanMsg = 'Hold on a second... We adjusted the volume slightly to keep your drums punchy.';
          syncEngineVerdict('block', humanMsg, verdictRunId);
          setApplySuggestionsError(humanMsg);
          showNotification(humanMsg, 'warning', 5000);
          return;
        }

        // Update audio engine
        audioEngine.setProcessedBuffer(result.processedBuffer);
        audioEngine.enableProcessedSignal();
        setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing
        setCurrentConfig({});

        setProcessedMetrics(newMetrics);
        setAppliedSuggestionIds(newAppliedIds);

        // Regenerate Echo Report with updated audio
        handleGenerateEchoReport(newMetrics);

        syncEngineVerdict('accept', undefined, verdictRunId);
        showNotification(`Removed processor. Re-rendered audio.`, 'success', 2000);

      } catch (error) {
        console.error('Failed to remove suggestion:', error);
        showNotification('Failed to remove suggestion: ' + (error as Error).message, 'error', 3000);
      }
    });
  };

  // Apply selected AI recommendations
  const handleApplySuggestions = async (selectedActionsOverride?: ProcessingAction[]): Promise<boolean> => {
    if (!originalMetrics) return false;

    // NEW: Get selected actions from the actions array (prioritize, fallback to suggestions)
    const selectedActions = Array.isArray(selectedActionsOverride)
      ? selectedActionsOverride
      : (Array.isArray(analysisResult?.actions)
        ? analysisResult.actions.filter((a: ProcessingAction) => a?.isSelected)
        : []);

    if (selectedActions.length === 0) {
      setApplySuggestionsError('Please select at least one suggestion');
      return false;
    }

    setApplySuggestionsError(null);
    const verdictRunId = beginVerdictRun();

    let applySucceeded = false;
    let qualityBlocked = false;
    let qualityWarned = false;

    await runWithSteps([
      'Suspending Audio Engine',
      'Configuring DSP Chain',
      'Applying EQ & Dynamics',
      'Rendering High-Quality Audio',
      'Analyzing Output'
    ], async () => {
      try {
        console.log('[APPLY SUGGESTIONS] Using new pipeline with', selectedActions.length, 'actions');

        // NEW: Load original buffer to prevent cascading degradation
        if (originalBuffer) {
          await audioProcessingPipeline.loadAudio(originalBuffer);
        }

        // NEW: Process audio using the clean pipeline
        const result = await audioProcessingPipeline.processAudio(selectedActions, { preservationMode });
        const newMetrics = result.metrics;

        console.log('[APPLY SUGGESTIONS] Processing complete. Metrics:', newMetrics);

        if (result.preservation.blocked) {
          const warningMsg = 'Hold on a second... Punch Protection stepped in so the mix does not get squashed.';
          setApplySuggestionsError(warningMsg);
          showNotification(warningMsg, 'warning', 5000);
          syncEngineVerdict('block', warningMsg, verdictRunId);
          qualityBlocked = true;
          return;
        }

        // NEW: Check quality using Perceptual Diff
        if (originalMetrics) {
          const qualityVerdict = qualityAssurance.assessProcessingQuality(originalMetrics, newMetrics);

          console.log('\n' + '='.repeat(80));
          console.log('QUALITY ASSURANCE VERDICT');
          console.log('='.repeat(80));
          console.log(qualityAssurance.generateQualityReport(qualityVerdict));
          console.log('='.repeat(80) + '\n');

          if (qualityVerdict.shouldBlock) {
            const warningMsg = 'Hold on a second... We noticed a small issue (like clipping), so we paused that move.';
            setApplySuggestionsError(warningMsg);
            showNotification(warningMsg, 'warning', 5000);
            console.warn('[QUALITY] Processing blocked - quality verdict:', qualityVerdict);
            syncEngineVerdict('block', warningMsg, verdictRunId);
            qualityBlocked = true;
            return;
          }

          if (qualityVerdict.uiVerdict === 'warn') {
            const warningMsg = 'We adjusted the volume slightly to keep your drums punchy.';
            syncEngineVerdict('warn', warningMsg, verdictRunId);
            showNotification(`Applied with warning: ${warningMsg}`, 'warning', 3500);
            qualityWarned = true;
          } else {
            syncEngineVerdict('accept', undefined, verdictRunId);
          }
        }

        // Update audio engine and state
        audioEngine.setProcessedBuffer(result.processedBuffer);
        audioEngine.applyProcessingConfig({}); // Config already applied via pipeline
        audioEngine.enableProcessedSignal();
        setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing

        setProcessedMetrics(newMetrics);
        setHasAppliedChanges(true);

        // Track applied suggestions
        const newAppliedIds = selectedActions.map((a: ProcessingAction) => a.id);
        setAppliedSuggestionIds([...appliedSuggestionIds, ...newAppliedIds]);

        // Add to history
        historyManager.addEntry('preset_apply', 'Applied AI recommendations', {}, newMetrics, true);

        // Automatically trigger Echo Report generation after applying suggestions
        handleGenerateEchoReport(newMetrics);

        // Show success notification
        if (!qualityWarned) {
          showNotification(`${selectedActions.length} fix${selectedActions.length > 1 ? 'es' : ''} applied successfully`, 'success', 2000);
        }
        applySucceeded = true;

      } catch (error) {
        console.error('Failed to apply suggestions:', error);
        const errorMsg = 'Failed to apply suggestions: ' + (error as Error).message;
        setApplySuggestionsError(errorMsg);
        syncEngineVerdict('block', errorMsg, verdictRunId);
        showNotification(errorMsg, 'error', 3000);
      }
    });

    if (qualityBlocked) {
      return false;
    }
    return applySucceeded;
  };

  const handleCancelAutoMix = () => {
    autoMixAbortRef.current = true;
    setAutoMixProgress(prev => prev ? { ...prev, stage: 'Stopping' } : prev);
  };

  const handleImproveMyMix = async (): Promise<void> => {
    if (!originalBuffer || !originalMetrics) return;

    let selectedActions: ProcessingAction[] = [];
    const existingActions = Array.isArray(analysisResult?.actions)
      ? analysisResult.actions
      : [];

    if (existingActions.length === 0 || analysisResult?.genrePrediction === 'Ready for Analysis') {
      selectedActions = await handleRequestAIAnalysis({ autoSelectAll: true });
    } else {
      selectedActions = existingActions
        .filter((action: ProcessingAction) => action?.isEnabled !== false && !appliedSuggestionIds.includes(action.id))
        .map((action: ProcessingAction) => ({ ...action, isSelected: true }));

      setAnalysisResult((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          suggestions: (prev.suggestions || []).map((s: Suggestion) =>
            selectedActions.some(action => action.id === s.id) ? { ...s, isSelected: true } : s
          ),
          actions: (prev.actions || []).map((a: ProcessingAction) =>
            selectedActions.some(action => action.id === a.id) ? { ...a, isSelected: true } : a
          ),
        };
      });
    }

    if (selectedActions.length === 0) {
      showNotification('No major issues found. Your mix already sounds strong.', 'info', 2500);
      return;
    }

    const weightedActions = withLegendaryWeight(selectedActions, originalMetrics, preservationMode);

    setAnalysisResult((prev: any) => {
      if (!prev) return prev;
      const weightAction = weightedActions.find((action) => action.type === 'Saturation');
      if (!weightAction) return prev;
      const existingActions = (prev.actions || []).filter((action: ProcessingAction) => action.type !== 'Saturation');
      const nextActions = [...existingActions, weightAction];
      return {
        ...prev,
        actions: nextActions,
        suggestions: buildSuggestionsFromActions(nextActions),
      };
    });

    showNotification('Legendary Weight engaged: adding analog warmth without sacrificing punch.', 'info', 2400);
    await handleApplySuggestions(weightedActions);
  };

  const runAutoMix = async (mode: 'STANDARD' | 'FULL_STUDIO') => {
    if (!originalBuffer || !originalMetrics || isAutoMixing) return;

    setIsAutoMixing(true);
    const verdictRunId = beginVerdictRun();
    setAutoMixMode(mode);
    setAutoMixError(null);
    autoMixAbortRef.current = false;
    hasUserInitiatedProcessingRef.current = true;

    if (mode === 'FULL_STUDIO') {
      setFullStudioStatus('loading');
      const suiteResult = await loadFullStudioSuite();
      setFullStudioStatus(suiteResult.status);

      if (suiteResult.status === 'error') {
        showNotification(suiteResult.errors.join(' ') || 'Full Studio failed to load.', 'error', 3000);
        setIsAutoMixing(false);
        setAutoMixMode(null);
        return;
      }
      setHasAppliedChanges(true);
    }

    try {
      const { analyzeAudioBuffer, analyzeMastering, generateProcessingActions } = await import('./services/masteringAnalyzer');

      let iteration = 0;
      let workingMetrics: AudioMetrics = { ...originalMetrics };
      let workingBuffer: AudioBuffer = originalBuffer;
      const accumulatedActions: ProcessingAction[] = [];
      const actionSignatures = new Set<string>();

      const getActionSignature = (action: ProcessingAction): string => {
        if (action.refinementType === 'bands' && Array.isArray(action.bands)) {
          const bandsSig = action.bands
            .map(b => `${Math.round(b.freqHz)}:${b.gainDb}:${b.q ?? ''}`)
            .join('|');
          return `bands:${action.type}:${bandsSig}`;
        }
        if (action.refinementType === 'parameters' && Array.isArray(action.params)) {
          const paramsSig = action.params.map(p => `${p.name}:${p.value}`).join('|');
          return `params:${action.type}:${paramsSig}`;
        }
        return `misc:${action.type}:${action.label ?? action.description ?? ''}`;
      };

      while (iteration < AUTO_MIX_MAX_ITERATIONS && !autoMixAbortRef.current) {
        iteration += 1;
        setAutoMixProgress({
          iteration,
          maxIterations: AUTO_MIX_MAX_ITERATIONS,
          stage: 'Analyzing'
        });

        let report;
        try {
          report = analyzeAudioBuffer(workingBuffer, workingMetrics);
        } catch (error) {
          console.warn('[AutoMix] Advanced analysis failed, falling back to basic metrics', error);
          report = analyzeMastering(workingMetrics);
        }

        const score = report.score?.total ?? 0;
        setAutoMixProgress({
          iteration,
          maxIterations: AUTO_MIX_MAX_ITERATIONS,
          stage: 'Scoring',
          score
        });

        if (score >= AUTO_MIX_TARGET_SCORE) {
          setEchoReport(report);
          setEchoReportStatus('success');
          break;
        }

        const actions = generateProcessingActions(workingMetrics);
        const newActions = actions.filter(action => {
          const signature = getActionSignature(action);
          if (actionSignatures.has(signature)) return false;
          actionSignatures.add(signature);
          return true;
        });

        if (newActions.length === 0) {
          break;
        }

        newActions.forEach(action => {
          action.isSelected = true;
          action.isApplied = true;
        });
        accumulatedActions.push(...newActions);

        setAutoMixProgress({
          iteration,
          maxIterations: AUTO_MIX_MAX_ITERATIONS,
          stage: 'Applying fixes',
          score
        });

        await audioProcessingPipeline.loadAudio(originalBuffer);
        const result = await audioProcessingPipeline.processAudio(accumulatedActions, { preservationMode });
        if (result.preservation.blocked) {
          const warningMsg = 'Punch Protection stepped in during Smart Polish to keep the groove alive.';
          showNotification(warningMsg, 'warning', 5000);
          syncEngineVerdict('block', warningMsg, verdictRunId);
          accumulatedActions.splice(-newActions.length);
          break;
        }
        const qualityVerdict = qualityAssurance.assessProcessingQuality(workingMetrics, result.metrics);
        if (qualityVerdict.shouldBlock) {
          const warningMsg = 'Hold on a second... We skipped one move to keep your mix solid in mono.';
          showNotification(warningMsg, 'warning', 5000);
          console.warn('[AutoMix] Processing blocked - quality verdict:', qualityVerdict);
          syncEngineVerdict('block', warningMsg, verdictRunId);
          accumulatedActions.splice(-newActions.length);
          break;
        }
        if (qualityVerdict.uiVerdict === 'warn') {
          syncEngineVerdict('warn', 'We skipped the widening to keep your mix sounding solid in mono.', verdictRunId);
        } else {
          syncEngineVerdict('accept', undefined, verdictRunId);
        }

        workingBuffer = result.processedBuffer;
        workingMetrics = result.metrics;

        setProcessedMetrics(result.metrics);
        setHasAppliedChanges(true);

        if (mode === 'STANDARD') {
          audioEngine.setProcessedBuffer(result.processedBuffer);
          audioEngine.enableProcessedSignal();
          setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing
        }

        setAppliedSuggestionIds(accumulatedActions.map(action => action.id));
        setAnalysisResult(prev => ({
          ...(prev || {
            metrics: result.metrics,
            suggestions: [],
            actions: [],
            frequencyData: [],
            mixReadiness: 'in_progress'
          }),
          metrics: result.metrics,
          actions: accumulatedActions,
          suggestions: buildSuggestionsFromActions(accumulatedActions),
          genrePrediction: `${mode === 'FULL_STUDIO' ? 'Full Studio' : 'Auto Mix'} Pass ${iteration}`
        }));
      }

      const finalConfig = actionsToConfig(accumulatedActions);
      setCurrentConfig(finalConfig);

      if (mode === 'FULL_STUDIO') {
        audioEngine.setProcessedBuffer(null);
        audioEngine.setBuffer(originalBuffer);
        audioEngine.applyProcessingConfig(finalConfig);
        showNotification('Full Studio chain is active.', 'success', 2000);
      }

      if (workingBuffer !== originalBuffer) {
        handleGenerateEchoReport(workingMetrics);
        showNotification(`${mode === 'FULL_STUDIO' ? 'Full Studio' : 'Auto Mix'} complete: ${iteration} pass${iteration > 1 ? 'es' : ''}`, 'success', 2500);
      } else {
        showNotification(`${mode === 'FULL_STUDIO' ? 'Full Studio' : 'Auto Mix'} found no actionable changes`, 'info', 2000);
      }
    } catch (error) {
      console.error('[AutoMix] Failed:', error);
      setAutoMixError((error as Error).message);
      syncEngineVerdict('block', (error as Error).message, verdictRunId);
      showNotification('Auto Mix failed: ' + (error as Error).message, 'error', 3000);
    } finally {
      setIsAutoMixing(false);
      setAutoMixProgress(null);
      autoMixAbortRef.current = false;
      setAutoMixMode(null);
    }
  };

  const handleAutoMix = async () => {
    await runAutoMix('STANDARD');
  };

  const handleFullStudioAutoMix = async () => {
    await runAutoMix('FULL_STUDIO');
  };

  // Generate Echo Report
  const handleGenerateEchoReport = async (overrideProcessedMetrics?: AudioMetrics) => {
    const metricsToUse = overrideProcessedMetrics || processedMetrics;
    if (!originalMetrics || !metricsToUse) {
      console.warn('Cannot generate Echo Report without metrics');
      return;
    }

    setEchoReportStatus('loading');

    try {
      // Prepare echo metrics for the service
      // Map 3-band tonal balance to 5-band approximate if necessary
      const originalTonal = originalMetrics.spectralBalance || { low: 0.33, mid: 0.33, high: 0.33 };
      const processedTonal = metricsToUse.spectralBalance || { low: 0.33, mid: 0.33, high: 0.33 };

      const echoMetrics = {
        before: {
          tonalBalance: { 
            low: originalTonal.low, 
            lowMid: originalTonal.low * 0.8, // Approximation
            mid: originalTonal.mid, 
            highMid: originalTonal.high * 0.8, // Approximation
            high: originalTonal.high 
          },
          rms: originalMetrics.rms,
          peak: originalMetrics.peak,
          crestFactor: originalMetrics.crestFactor,
          stereoWidth: 1.0 // Default or needs calculation
        },
        after: {
          tonalBalance: {
            low: processedTonal.low,
            lowMid: processedTonal.low * 0.8,
            mid: processedTonal.mid,
            highMid: processedTonal.high * 0.8,
            high: processedTonal.high
          },
          rms: metricsToUse.rms,
          peak: metricsToUse.peak,
          crestFactor: metricsToUse.crestFactor,
          stereoWidth: 1.0
        },
        issues: [] // Will be populated by the service if needed
      };

      // Use local mastering analyzer (no API calls, instant results)
      const { analyzeMastering } = await import('./services/masteringAnalyzer');
      const report = analyzeMastering(metricsToUse);

      setEchoReport(report);
      setEchoReportStatus('success');
    } catch (error) {
      console.error('Echo Report generation failed:', error);
      setEchoReportStatus('error');
    }
  };

  // Apply Echo Report action
  const handleApplyEchoAction = async (action: any): Promise<boolean> => {
    if (snapshotABActive) {
      handleClearSnapshotAB();
    }
    setEchoActionStatus('idle');
    setEchoActionError(null);
    const verdictRunId = beginVerdictRun();
    let success = false;

    await runWithSteps([
      `Applying ${action.type || 'Fix'}...`,
      'Calculating new parameters',
      'Rendering Processed Audio',
      'Analyzing Results'
    ], async () => {
      try {
        // Build config from echo action
        const actionConfig: ProcessingConfig = { ...currentConfig };

        // Parse action parameters and update config
        // CRITICAL FIX: Respect enabledByDefault flags to prevent over-execution
        // This ensures "Apply All" applies only safe defaults, not full-force processing
        if (action.refinementType === 'bands' && action.bands) {
          actionConfig.eq = action.bands
            .filter((band: any) => {
              // BODY PROTECTION: Never cut the body/weight frequencies (150-500Hz)
              // This is critical for mix clarity and warmth
              const isBodyRange = band.freqHz >= 150 && band.freqHz <= 500;
              const isCut = band.gainDb < 0;
              if (isBodyRange && isCut) {
                console.log(`[PROTECTION] Blocking ${band.freqHz}Hz cut - protects mix body`);
                return false; // Skip cuts in body range
              }
              return band.enabledByDefault !== false; // Include all other enabled bands
            })
            .map((band: any) => {
              // RESTRAINT GUARDRAIL: Cap high-frequency cuts to prevent gloss
              // High-freq EQ cuts should never exceed -3dB to avoid over-refinement
              // De-esser handles sibilance control; EQ provides coarse shaping only
              const isHighFreq = band.freqHz >= 5000;
              const isCut = band.gainDb < 0;
              const cappedGain = isHighFreq && isCut
                ? Math.max(band.gainDb, -3) // Cap cuts at -3dB max
                : band.gainDb;

              return {
                frequency: band.freqHz,
                gain: cappedGain,
                type: 'peaking' as any,
                q: 0.7  // Wider Q for more transparent, less peaky boosts/cuts
              };
            });
        }

        if (action.refinementType === 'parameters' && action.params) {
          // Extract parameters from action
          const params: any = {};
          action.params.forEach((p: any) => {
            if (p.enabledByDefault === false) return;
            params[p.name] = p.value;
          });

          // Apply based on action type
          if (action.type === 'Compression' || action.type === 'Dynamics') {
            actionConfig.compression = {
              threshold: params.threshold ?? -12,
              ratio: params.ratio ?? 1.5,
              attack: params.attack ?? 0.010,
              release: params.release ?? 0.100,
              makeupGain: 0
            };
          }

          if (action.type === 'Limiter') {
            actionConfig.limiter = {
              threshold: params.threshold ?? -1.0,
              ratio: 20,
              attack: 0.005,
              release: params.release ?? 0.100
            };
          }

          // Apply input gain if present
          if (params.inputGain !== undefined) {
            actionConfig.inputTrimDb = params.inputGain;
          }
        }

        // Process the audio with the action config
        const processedBuffer = await audioEngine.renderProcessedAudio(actionConfig);
        audioEngine.setProcessedBuffer(processedBuffer);
        audioEngine.applyProcessingConfig(actionConfig);
        audioEngine.enableProcessedSignal(); // Switch to processed audio
        setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing
        setCurrentConfig(actionConfig);

        // Update metrics
        const newMetrics = mixAnalysisService.analyzeStaticMetrics(processedBuffer);
        const estimatedLUFS = newMetrics.rms + 3;
        newMetrics.lufs = {
          integrated: estimatedLUFS,
          shortTerm: estimatedLUFS,
          momentary: estimatedLUFS,
          loudnessRange: newMetrics.crestFactor,
          truePeak: newMetrics.peak
        };
        setProcessedMetrics(newMetrics);
        setHasAppliedChanges(true); // Mark changes applied

        // Add to history
        if (originalMetrics) {
          historyManager.addEntry('echo_action', `Applied: ${action.label}`, actionConfig, newMetrics, true);
        }

        // Regenerate Echo Report with updated metrics
        // Pass newMetrics directly to avoid React state timing issues
        handleGenerateEchoReport(newMetrics);

        syncEngineVerdict('accept', undefined, verdictRunId);
        showNotification('Applied Successfully - Score Updated!', 'success', 2000);
        setEchoActionStatus('idle'); // Reset status immediately
        success = true;
      } catch (error) {
        console.error('Failed to apply echo action:', error);
        showNotification('Failed to apply action: ' + (error as Error).message, 'error', 3000);
        setEchoActionStatus('idle');
        setEchoActionError(null);
        success = false;
      }
    });

    return success;
  };

  // Commit changes
  const handleCommit = async (config: ProcessingConfig): Promise<AudioMetrics | null> => {
    if (snapshotABActive) {
      handleClearSnapshotAB();
    }
    setIsCommitting(true);
    const verdictRunId = beginVerdictRun();
    let resultMetrics: AudioMetrics | null = null;

    await runWithSteps([
        'Committing Changes',
        'Rendering Full Resolution Audio',
        'Updating Analysis'
    ], async () => {
        try {
            // Render processed audio with the config
            const processedBuffer = await audioEngine.renderProcessedAudio(config);
            audioEngine.setProcessedBuffer(processedBuffer);
            audioEngine.enableProcessedSignal(); // Switch to processed audio
            setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing

            // Analyze the processed result
            const newMetrics = mixAnalysisService.analyzeStaticMetrics(processedBuffer);
            const estimatedLUFS = newMetrics.rms + 3;
            newMetrics.lufs = {
                integrated: estimatedLUFS,
                shortTerm: estimatedLUFS,
                momentary: estimatedLUFS,
                loudnessRange: newMetrics.crestFactor,
                truePeak: newMetrics.peak
            };

            setProcessedMetrics(newMetrics);
            setHasAppliedChanges(true); // Mark changes applied on commit
            syncEngineVerdict('accept', undefined, verdictRunId);

            // Persist EQ settings to localStorage
            saveEQSettings(eqSettings);
            saveDynamicEQSettings(dynamicEq);

            // Add to revision log
            if (originalMetrics) {
                const revision: RevisionEntry = {
                id: `rev-${Date.now()}`,
                timestamp: Date.now(),
                summary: 'Committed processing changes',
                appliedActions: [],
                processingConfig: config,
                beforeMetrics: originalMetrics,
                afterMetrics: newMetrics
                };
                setRevisionLog([...revisionLog, revision]);

                // Add to history
                historyManager.addEntry('commit', 'Committed changes', config, newMetrics, true);
            }

            // Note: Echo Report regeneration skipped on commit
            // Users can click "Refresh Score Card" in the Echo Report panel to see final scores
            console.log('[App] Commit complete - user can refresh Echo Report to see final scores');

            resultMetrics = newMetrics;
        } catch (error) {
            console.error('Commit failed:', error);
        }
    });

    setIsCommitting(false);
    return resultMetrics;
  };

  // Handle config changes from processing panel
  const configChangeTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const historyDebounceRef = useRef<NodeJS.Timeout | null>(null);

  const isCompressionActive = (compression?: ProcessingConfig['compression']) => {
    if (!compression) return false;
    const ratio = compression.ratio ?? 1;
    const makeupGain = compression.makeupGain ?? 0;
    return ratio > 1.01 || makeupGain !== 0;
  };

  const isLimiterActive = (limiter?: ProcessingConfig['limiter']) => {
    if (!limiter) return false;
    const ratio = limiter.ratio ?? 1;
    return ratio > 1.01;
  };

  const isNoOpProcessingConfig = (config: ProcessingConfig) => {
    const hasEq = config.eq?.some(band => band.gain !== 0) ?? false;
    const hasDynamicEq = config.dynamicEq?.some(band => band.enabled) ?? false;
    const hasSaturation = (config.saturation?.amount ?? 0) > 0;
    const hasTransient = config.transientShaper
      ? config.transientShaper.attack !== 0 || config.transientShaper.sustain !== 0 || config.transientShaper.mix !== 1
      : false;
    const hasImager = config.stereoImager
      ? ((config.stereoImager.lowWidth + config.stereoImager.midWidth + config.stereoImager.highWidth) / 3) !== 1
      : false;
    const hasReverb = (config.motionReverb?.mix ?? 0) > 0;
    const hasDeEsser = (config.deEsser?.amount ?? 0) > 0;
    const hasPitch = config.pitch?.enabled ?? false;
    const hasGate = config.gateExpander?.enabled ?? false;
    const hasTruePeak = config.truePeakLimiter?.enabled ?? false;
    const hasClipper = config.clipper?.enabled ?? false;
    const hasInputTrim = config.inputTrimDb !== undefined && config.inputTrimDb !== 0;
    const hasOutputTrim = config.outputTrimDb !== undefined && config.outputTrimDb !== 0;

    return !(
      isCompressionActive(config.compression) ||
      isLimiterActive(config.limiter) ||
      hasEq ||
      hasDynamicEq ||
      hasSaturation ||
      hasTransient ||
      hasImager ||
      hasReverb ||
      hasDeEsser ||
      hasPitch ||
      hasGate ||
      hasTruePeak ||
      hasClipper ||
      hasInputTrim ||
      hasOutputTrim
    );
  };

  const handleConfigChange = (config: ProcessingConfig) => {
    if (snapshotABActive) {
      handleClearSnapshotAB();
    }
    if (
      process.env.NODE_ENV !== 'production' &&
      !hasAppliedChanges &&
      !hasUserInitiatedProcessingRef.current &&
      !isNoOpProcessingConfig(config)
    ) {
      throw new Error('[P0] Processing chain built without user-applied changes');
    }
    setCurrentConfig(config);
    audioEngine.applyProcessingConfig(config);

    // Debounced history entry (300ms) for undo/redo support
    if (historyDebounceRef.current) clearTimeout(historyDebounceRef.current);
    historyDebounceRef.current = setTimeout(() => {
      if (originalMetrics) {
        historyManager.addEntry('eq_change', 'EQ adjusted', config, originalMetrics);
      }
    }, 300);

    if (isNoOpProcessingConfig(config)) {
      if (configChangeTimeoutRef.current) {
        clearTimeout(configChangeTimeoutRef.current);
      }
      audioEngine.setProcessedBuffer(null);
      audioEngine.resetToOriginal();
      setProcessedMetrics(null);
      setHasAppliedChanges(false);
      setIsAbComparing(false);
      return;
    }

    // Debounce the re-render to avoid too many offline renders during rapid slider adjustments
    if (configChangeTimeoutRef.current) {
      clearTimeout(configChangeTimeoutRef.current);
    }

    configChangeTimeoutRef.current = setTimeout(async () => {
      try {
        // Re-render processed audio with new EQ settings for real-time preview
        const processedBuffer = await audioEngine.renderProcessedAudio(config);
        audioEngine.setProcessedBuffer(processedBuffer);
        audioEngine.enableProcessedSignal();
        setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing
        setHasAppliedChanges(true);
        console.log('[App] Real-time config rendered and applied');
      } catch (error) {
        console.error('[App] Failed to render config changes:', error);
      }
    }, 300); // 300ms debounce for re-rendering
  };

  const handlePluginChange = useCallback(() => {
    hasUserInitiatedProcessingRef.current = true;
    audioEngine.refreshExternalPluginChain();
  }, []);

  // ── Engineer Style Matching ──────────────────────────────────────────────
  const handleApplyEngineerStyle = useCallback(
    (config: ProcessingConfig, engineerName: string) => {
      hasUserInitiatedProcessingRef.current = true;
      setHasAppliedChanges(true);
      setCurrentConfig(config);
      audioEngine.applyProcessingConfig(config);
      showNotification(`${engineerName} style applied`, 'success', 3000);
    },
    [audioEngine, showNotification]
  );

  // Sprint 4A: MIDI Export from current audio buffer
  const handleExportMIDI = useCallback(async () => {
    const buffer = audioEngine.getProcessedBuffer() || audioEngine.getOriginalBuffer();
    if (!buffer) {
      showNotification('No audio loaded for MIDI export', 'warning', 3000);
      return;
    }
    try {
      const notes = NoteTranscriptionService.transcribeAudioBufferToNotes(buffer);
      if (notes.length === 0) {
        showNotification('No pitched notes detected in this audio — MIDI export requires tonal content', 'warning', 4000);
        return;
      }
      // Convert to MidiData format
      const midiDataArray = notes.map(n => ({
        noteNumber: n.pitch,
        note: NoteTranscriptionService.midiNumberToNoteName(n.pitch),
        frequency: 440 * Math.pow(2, (n.pitch - 69) / 12),
        velocity: n.velocity,
        startTime: n.startTime * 1000, // seconds to ms
        duration: (n.endTime - n.startTime) * 1000,
        channel: 0,
      }));
      const trackName = currentFileName?.replace(/\.[^.]+$/, '') ?? 'Echo Track';
      const midiBytes = NoteTranscriptionService.buildMidiFile(midiDataArray, 120, trackName);
      const blob = new Blob([midiBytes], { type: 'audio/midi' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${trackName}.mid`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showNotification(`MIDI exported: ${notes.length} notes`, 'success', 3000);
    } catch (err: any) {
      showNotification('MIDI export failed: ' + (err.message ?? 'Unknown error'), 'error', 4000);
    }
  }, [currentFileName]);

  // Sprint 4B: Generate share URL
  const handleShareSession = useCallback(async () => {
    if (!originalMetrics) {
      showNotification('No session to share — load and process a track first', 'warning', 3000);
      return;
    }
    try {
      const url = await generateShareURL(
        currentFileName ?? 'Untitled',
        currentConfig,
        originalMetrics,
        echoReport?.summary ?? null
      );
      const copied = await copyToClipboard(url);
      if (copied) {
        setShareToastVisible(true);
        setTimeout(() => setShareToastVisible(false), 2500);
        showNotification('Share link copied to clipboard', 'success', 2500);
      } else {
        showNotification('Share URL: ' + url, 'info', 8000);
      }
    } catch (err: any) {
      showNotification('Failed to generate share link: ' + (err.message ?? ''), 'error', 4000);
    }
  }, [currentFileName, currentConfig, originalMetrics, echoReport]);

  // Handle config apply from Enhanced Control Panel
  const handleEnhancedConfigApply = async (config: ProcessingConfig, options: { fromHistory?: boolean } = {}) => {
    setCurrentConfig(config);
    audioEngine.applyProcessingConfig(config);
    if (config.pitch?.enabled && !audioEngine.canPreviewPitchRealtime()) {
      showNotification('Vocal Tune realtime preview disabled due to latency. Offline render will still apply.', 'warning', 4000);
    }

    if (isNoOpProcessingConfig(config)) {
      audioEngine.setProcessedBuffer(null);
      audioEngine.resetToOriginal();
      setProcessedMetrics(null);
      setHasAppliedChanges(false);
      setIsAbComparing(false);
      return;
    }

    // Render processed audio so changes are actually applied
    try {
      console.log('[App] Rendering processed audio for enhanced config...');
      const processedBuffer = await audioEngine.renderProcessedAudio(config);
      audioEngine.setProcessedBuffer(processedBuffer);
      audioEngine.enableProcessedSignal();
      setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing

      // Update metrics
      const newMetrics = audioEngine.analyzeStaticMetrics(processedBuffer);
      setProcessedMetrics(newMetrics);
      setHasAppliedChanges(true);

      if (originalMetrics && !options.fromHistory) {
        historyManager.addEntry('preset_apply', 'Applied preset/config', config, newMetrics, true);
      }

      console.log('[App] Enhanced config applied and rendered successfully');
      if (!options.fromHistory) showNotification('Preset applied. Press Play to hear it.', 'success', 2500);
    } catch (error) {
      console.error('[App] Failed to render enhanced config:', error);
      showNotification('That preset could not be applied. Your song is unchanged.', 'error', 4000);
    }
  };

  // Undo, Redo and the History list put a saved step back exactly as it sounded, using the audio kept with
  // that step. Re-rendering the step's settings is not enough: one-tap results live in the timeline, so their
  // saved settings are empty and re-rendering them wiped the result.
  const handleHistoryRestore = async (entry: HistoryEntry) => {
    const snapshot = historyManager.getBufferSnapshot(entry.id);
    if (snapshot && entry.action !== 'upload') {
      setCurrentConfig(entry.config);
      audioEngine.setProcessedBuffer(snapshot);
      audioEngine.enableProcessedSignal();
      setIsAbComparing(audioEngine.getBypassState());
      setProcessedMetrics(entry.metrics);
      setHasAppliedChanges(true);
      showNotification(`Back to: ${entry.description}`, 'info', 2400);
      return;
    }
    if (entry.action !== 'upload' && isNoOpProcessingConfig(entry.config)) {
      showNotification('That step can only be restored before the page is reloaded. Your song is unchanged.', 'warning', 4000);
      return;
    }
    await handleEnhancedConfigApply(entry.config, { fromHistory: true });
    showNotification(`Back to: ${entry.description}`, 'info', 2400);
  };
  historyRestoreRef.current = handleHistoryRestore;

  // Playback controls
  const requestStartPlayback = useCallback(async () => {
    setPlayIntent(true);
    try {
      await audioEngine.play();
      setIsPlaying(true);
      setPlayIntent(false);
      startAplSession();
    } catch (error) {
      setIsPlaying(false);
      // Keep intent true: user asked to play, but iOS/Safari may require a tap to resume.
      console.warn('[App] Playback start blocked or failed', error);
    }
  }, [startAplSession]);

  const requestStopPlayback = useCallback(() => {
    setPlayIntent(false);
    setIsPlaying(false);
    audioEngine.pause();
    pauseAplSession();
  }, [pauseAplSession]);

  const handleTogglePlayback = useCallback(() => {
    if (isPlaying || playIntent) {
      requestStopPlayback();
      return;
    }
    void requestStartPlayback();
  }, [isPlaying, playIntent, requestStartPlayback, requestStopPlayback]);

  // When a song plays through to the end, the engine stops by itself: put the play button back to Play.
  useEffect(() => audioEngine.onPlaybackEnded(() => {
    setPlayIntent(false);
    setIsPlaying(false);
    pauseAplSessionRef.current();
  }), []);

  // iOS/mobile hardening: avoid "UI says playing but audio is dead" after backgrounding or tab switches.
  const wasPlayingBeforeHideRef = useRef(false);
  useEffect(() => {
    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        wasPlayingBeforeHideRef.current = isPlaying;
        if (isPlaying || playIntent) {
          requestStopPlayback();
        }
        return;
      }

      // On return: only prompt for resume if user was actually playing and the context isn't running.
      if (wasPlayingBeforeHideRef.current) {
        wasPlayingBeforeHideRef.current = false;
        const state = String(audioEngine.getAudioContext().state);
        if (state !== 'running') {
          setPlayIntent(true);
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [isPlaying, playIntent, requestStopPlayback]);

  useEffect(() => {
    const running = String(audioContextState) === 'running';
    if (isPlaying && !running) {
      console.warn('[App] AudioContext suspended while playing; stopping transport to keep UI truthful.');
      audioEngine.pause();
      pauseAplSession();
      setIsPlaying(false);
      setPlayIntent(true);
    }
  }, [audioContextState, isPlaying, pauseAplSession]);

  useEffect(() => {
    // Persist last known AudioContext state for debug copying.
    debugTelemetryService.setAudioContextInfo('single', {
      state: String(audioContextState),
      sampleRate: audioEngine.getAudioContext().sampleRate,
    });
  }, [audioContextState]);

  const copyDebugInfo = useCallback(async () => {
    const snapshot = {
      ts: new Date().toISOString(),
      appVersion,
      href: typeof window !== 'undefined' ? window.location.href : 'n/a',
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : 'n/a',
      viewport: typeof window !== 'undefined'
        ? {
            w: window.innerWidth,
            h: window.innerHeight,
            dpr: window.devicePixelRatio,
          }
        : null,
      state: {
        appState,
        activeMode,
        engineMode,
        currentFileName,
        hasAppliedChanges,
        isAbComparing,
        isPlaying,
        playIntent,
      },
      audioContexts: debugTelemetryService.getAudioContextInfo(),
      recentErrors: debugTelemetryService.getRecentErrors(),
    };

    const text = JSON.stringify(snapshot, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      showNotification('Debug info copied to clipboard', 'success', 2500);
      return;
    } catch (err) {
      // Fallback for older browsers / insecure contexts.
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showNotification('Debug info copied to clipboard', 'success', 2500);
      } catch (fallbackErr) {
        console.warn('[App] Failed to copy debug info', err, fallbackErr);
        showNotification('Unable to copy debug info on this device. Try a different browser.', 'warning', 3500);
      }
    }
  }, [
    activeMode,
    appState,
    appVersion,
    currentFileName,
    engineMode,
    hasAppliedChanges,
    isAbComparing,
    isPlaying,
    playIntent,
    showNotification,
  ]);

  // A/B bypass toggle - only works if changes have been applied
  const handleToggleAB = () => {
    if (snapshotABActive) {
      const newBypassState = !isAbComparing;
      setIsAbComparing(newBypassState);
      audioEngine.setBypass(newBypassState);
      return;
    }
    if (!hasAppliedChanges) return; // Don't allow A/B until changes applied
    const newBypassState = !isAbComparing;
    setIsAbComparing(newBypassState);
    audioEngine.setBypass(newBypassState);
  };

  // Play raw original audio with zero processing
  const handlePlayRawAudio = () => {
    if (!originalBuffer) return;
    if (snapshotABActive) {
      handleClearSnapshotAB();
    }
    audioEngine.resetToOriginal();
    setIsPlaying(false);
    setPlayIntent(false);
    // RAW plays the original file, so A/B, the labels and the meters must say Original, not Processed.
    setIsAbComparing(Boolean(audioEngine.getProcessedBuffer()));
    void requestStartPlayback();
  };

  // Track Delete + Reset - returns to upload state
  const handleDeleteTrack = async (reviewApproved=false) => {
    if (!reviewApproved && !confirm('Delete current track and start over? All unsaved changes will be lost.')) return;

    // Stop playback
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
      pauseAplSession();
    }

    if (snapshotABActive) {
      handleClearSnapshotAB();
    }

    // Clear all audio buffers
    audioEngine.setBuffer(null);
    audioEngine.setProcessedBuffer(null);
    stopAplSession();

    // Reset all state
    setAppState(AppState.IDLE);
    setCurrentFileName('');
    setOriginalMetrics(null);
    setProcessedMetrics(null);
    setAnalysisResult(null);
    setOriginalBuffer(null);
    setHasAppliedChanges(false);
    setIsAbComparing(false);
    setCurrentConfig({});
    setAppliedSuggestionIds([]);
    setEchoReport(null);
    setEchoReportStatus('idle');
    setShadowTelemetry(null);
    setLatestEngineVerdict(null);
    setLatestEngineVerdictReason(null);
    setReferenceTrack(null);
    setReferenceSignature(null);
    setRevisionLog([]);

    // Clear autosave
    await sessionManager.clearSession();

    // Clear history
    historyManager.clear();

    console.log('[App] Track deleted, returned to upload state');
  };

  // Logo click handler - returns to home/upload state
  const handleLogoClick = () => {
    // If already on upload screen, do nothing
    if (appState === AppState.IDLE) return;

    // Confirm before returning to home to prevent accidental clicks
    if (!confirm('Return to home? Your current session will be saved and you can restore it.')) return;

    // Stop playback
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
      pauseAplSession();
    }

    if (snapshotABActive) {
      handleClearSnapshotAB();
    }

    // Clear all audio buffers
    audioEngine.setBuffer(null);
    audioEngine.setProcessedBuffer(null);
    stopAplSession();

    // Reset to upload state
    // NOTE: We do NOT clear the session here, so the restore dialog will appear
    setAppState(AppState.IDLE);
    setCurrentFileName('');
    setOriginalMetrics(null);
    setProcessedMetrics(null);
    setAnalysisResult(null);
    setOriginalBuffer(null);
    setHasAppliedChanges(false);
    setIsAbComparing(false);
    setCurrentConfig({});
    setAppliedSuggestionIds([]);
    setEchoReport(null);
    setEchoReportStatus('idle');
    setShadowTelemetry(null);
    setLatestEngineVerdict(null);
    setLatestEngineVerdictReason(null);
    setReferenceTrack(null);
    setReferenceSignature(null);
    setRevisionLog([]);
    historyManager.clear();

    // Re-check for pending session and show restore dialog
    const savedSession = sessionManager.getSession();
    if (savedSession) {
      setPendingSession(savedSession);
      setLastImportedSessionSummary(buildImportedSessionSummary(savedSession));
      setShowRestoreDialog(true);
    }

    console.log('[App] Logo clicked, returned to upload state with session preserved');
  };

  const resolveSnapshotBuffer = async (entry: HistoryEntry): Promise<AudioBuffer | null> => {
    const cached = historyManager.getBufferSnapshot(entry.id);
    if (cached) return cached;
    if (!originalBuffer) return null;

    const buffer = await audioEngine.renderProcessedAudio(entry.config);
    historyManager.setBufferSnapshot(entry.id, buffer);
    return buffer;
  };

  const activateSnapshotAB = async (aId: string, bId: string) => {
    const entries = historyManager.getAllEntries();
    const entryA = entries.find(entry => entry.id === aId);
    const entryB = entries.find(entry => entry.id === bId);
    if (!entryA || !entryB) return;

    const [bufferA, bufferB] = await Promise.all([
      resolveSnapshotBuffer(entryA),
      resolveSnapshotBuffer(entryB)
    ]);

    if (!bufferA || !bufferB) return;

    audioEngine.enableSnapshotAB(bufferA, bufferB);
    setSnapshotABActive(true);
    setIsAbComparing(true);
  };

  const handleClearSnapshotAB = () => {
    if (audioEngine.isSnapshotABActive()) {
      audioEngine.disableSnapshotAB();
    }
    setSnapshotABActive(false);
    setSnapshotAId(null);
    setSnapshotBId(null);
    setSnapshotALabel(null);
    setSnapshotBLabel(null);
    setIsAbComparing(false);
  };

  const handleSetSnapshotA = async (entry: HistoryEntry) => {
    const buffer = await resolveSnapshotBuffer(entry);
    if (!buffer) {
      showNotification('Unable to capture Snapshot A', 'error', 2000);
      return;
    }
    setSnapshotAId(entry.id);
    setSnapshotALabel(entry.description);
    if (snapshotBId && snapshotBId !== entry.id) {
      await activateSnapshotAB(entry.id, snapshotBId);
    }
  };

  const handleSetSnapshotB = async (entry: HistoryEntry) => {
    const buffer = await resolveSnapshotBuffer(entry);
    if (!buffer) {
      showNotification('Unable to capture Snapshot B', 'error', 2000);
      return;
    }
    setSnapshotBId(entry.id);
    setSnapshotBLabel(entry.description);
    if (snapshotAId && snapshotAId !== entry.id) {
      await activateSnapshotAB(snapshotAId, entry.id);
    }
  };

  /**
   * Jump to a specific history entry and restore its state
   */
  const handleJumpToHistoryEntry = async (entry: HistoryEntry) => {
    try {
      if (snapshotABActive) {
        handleClearSnapshotAB();
      }
      console.log('[App] Jumping to history entry:', entry.id, entry.description);

      // Apply the config from the history entry
      setCurrentConfig(entry.config);
      audioEngine.applyProcessingConfig(entry.config);

      // Render processed audio with the historical config
      if (originalBuffer) {
        const processedBuffer = await audioEngine.renderProcessedAudio(entry.config);
        audioEngine.setProcessedBuffer(processedBuffer);
        audioEngine.enableProcessedSignal();
        setIsAbComparing(audioEngine.getBypassState()); // keep the A/B labels and meters on what is actually playing

        // Update metrics
        const newMetrics = audioEngine.analyzeStaticMetrics(processedBuffer);
        setProcessedMetrics(newMetrics);
        setHasAppliedChanges(true);
      }

      // Jump in history manager
      historyManager.jumpToEntry(entry.id);

      // Close timeline
      setShowHistoryTimeline(false);

      console.log('[App] Successfully jumped to history entry');
    } catch (error) {
      console.error('[App] Failed to jump to history entry:', error);
      alert('Failed to restore history state. Please try again.');
    }
  };

  /**
   * Handle AI-generated song completion and route to Multi-Stem Workspace
   */
  const handleSongGenerated = async (song: GeneratedSong) => {
    try {
      console.log('[App] Song generated, routing to Multi-Stem Workspace:', song);

      // Create stems from generated song
      const newStems: Stem[] = [
        {
          id: 'ai-vocals',
          name: 'AI Vocals',
          type: 'vocals',
          buffer: song.stems.vocals,
          metrics: audioEngine.analyzeStaticMetrics(song.stems.vocals),
          config: { volumeDb: 0, isMuted: false, eq: [], isSoaped: false }
        },
        {
          id: 'instrumental',
          name: 'Instrumental',
          type: 'other',
          buffer: song.stems.instrumental,
          metrics: audioEngine.analyzeStaticMetrics(song.stems.instrumental),
          config: { volumeDb: -3, isMuted: false, eq: [] }
        }
      ];

      // Set stems for Multi-Stem Workspace
      setGeneratedStems(newStems);

      // Switch to Multi mode
      setActiveMode('MULTI');

      console.log('[App] Successfully routed to Multi-Stem Workspace with', newStems.length, 'stems');
    } catch (error) {
      console.error('[App] Failed to route generated song:', error);
      alert('Failed to load generated song. Please try again.');
    }
  };

  /**
   * Route generated song directly into Single Track mastering flow.
   */
  const handleSongOpenSingleTrack = async (song: GeneratedSong) => {
    try {
      if (snapshotABActive) {
        handleClearSnapshotAB();
      }
      stopAplSession();
      setAplProposals([]);
      setAplDataSource('real');
      setAplDataSourceReason(null);

      setAppState(AppState.LOADING);
    setIsBooting(true);
      setActiveMode('SINGLE');

      audioEngine.setProcessedBuffer(null);
      audioEngine.setBuffer(song.buffer);

      const metrics = mixAnalysisService.analyzeStaticMetrics(song.buffer);
      const estimatedLUFS = metrics.rms + 3;
      metrics.lufs = {
        integrated: estimatedLUFS,
        shortTerm: estimatedLUFS,
        momentary: estimatedLUFS,
        loudnessRange: metrics.crestFactor,
        truePeak: metrics.peak,
      };

      setCurrentFileName(`${song.name}.wav`);
      setOriginalMetrics(metrics);
      setProcessedMetrics(null);
      setOriginalBuffer(song.buffer);
      setHasAppliedChanges(false);
      setShadowTelemetry(null);
      setLatestEngineVerdict(null);
      setLatestEngineVerdictReason(null);
      setCurrentConfig({});
      hasUserInitiatedProcessingRef.current = false;
      setEqSettings(defaultEqSettings);
      setDynamicEq(defaultDynamicEq);
      setListeningPassData(null);
      setLLMGuidance(null);
      setAnalysisResult({
        metrics,
        suggestions: [],
        genrePrediction: 'Ready for Analysis',
        frequencyData: [],
        mixReadiness: 'in_progress'
      });

      historyManager.addEntry('upload', `Loaded AI Studio song: ${song.name}`, {}, metrics);
      setAppState(AppState.READY);
    } catch (error) {
      console.error('[App] Failed to open generated song in single track mode:', error);
      alert('Failed to open generated song in Single Track. Please try again.');
      setAppState(AppState.IDLE);
    }
  };

  // Selected suggestion count (only unapplied)
  const selectedSuggestionCount = analysisResult?.suggestions.filter((s: Suggestion) => s.isSelected && !appliedSuggestionIds.includes(s.id)).length || 0;
  const displayTelemetry = shadowTelemetry
    ? shadowTelemetry
    : (echoReport
      ? {
          analysisRunId: -1,
          classicalScore: echoReport.score?.total,
          quantumScore: echoReport.quantumScore,
          shadowDelta: echoReport.shadowDelta,
          quantumConfidence: echoReport.quantumConfidence,
          humanIntentIndex: echoReport.humanIntentIndex,
          intentCoreActive: echoReport.intentCoreActive
        }
      : null);
  const normalizedCurrentTrackName = currentFileName ? currentFileName.replace(/\.[^/.]+$/, '') : '';
  const currentTrackMatchScore = (
    batchState.profile && originalMetrics
      ? CohesionEngine.calculateTrackVibeMatch(
          deriveCohesionTrackReportFromMetrics(
            normalizedCurrentTrackName || `current-${Date.now()}`,
            normalizedCurrentTrackName || 'Current Track',
            originalMetrics,
            displayTelemetry?.humanIntentIndex
          ),
          batchState.profile
        )
      : null
  );
  const albumAverageMatch = (
    batchState.profile && cohesionTracks.length > 0
      ? Math.round(
          cohesionTracks.reduce((sum, track) => (
            sum + CohesionEngine.calculateTrackVibeMatch(track, batchState.profile!)
          ), 0) / cohesionTracks.length
        )
      : null
  );
  const currentTrackReport = useMemo(() => {
    if (!originalMetrics || !currentFileName) return null;
    return deriveCohesionTrackReportFromMetrics(
      currentFileName.replace(/\.[^/.]+$/, '') || currentFileName,
      currentFileName.replace(/\.[^/.]+$/, '') || 'Current Track',
      originalMetrics,
      displayTelemetry?.humanIntentIndex
    );
  }, [currentFileName, originalMetrics, displayTelemetry?.humanIntentIndex]);

  const albumAuthorityAnalysis = useMemo(() => {
    if (!batchState.profile || cohesionTracks.length === 0) return null;
    return analyzeAlbumAuthority({
      profile: batchState.profile,
      tracks: cohesionTracks,
      currentTrack: currentTrackReport,
      preservationMode,
    });
  }, [batchState.profile, cohesionTracks, currentTrackReport, preservationMode]);

  const referenceDeltaAnalysis = useMemo(() => {
    if (!referenceTrack || !originalMetrics || !currentSignature) return null;
    return analyzeReferenceDelta({
      currentMetrics: originalMetrics,
      referenceMetrics: referenceTrack.metrics,
      currentSignature,
      referenceSignature: referenceSignature ?? undefined,
      lowEnd: analysisResult?.lowEndAnalysis,
      phaseCMastering: analysisResult?.phaseCMasteringAnalysis,
    });
  }, [analysisResult?.lowEndAnalysis, analysisResult?.phaseCMasteringAnalysis, currentSignature, originalMetrics, referenceSignature, referenceTrack]);

  const sessionFinishAuthorityAnalysis = useMemo(() => {
    if (!analysisResult) return null;
    return analyzeSessionFinishAuthority({
      narrative: analysisResult.sessionNarrativeAnalysis,
      consequence: analysisResult.perceptualConsequenceAnalysis,
      album: albumAuthorityAnalysis,
      referenceDelta: referenceDeltaAnalysis,
      phaseCMastering: analysisResult.phaseCMasteringAnalysis,
      lowEnd: analysisResult.lowEndAnalysis,
      vocalIntent: analysisResult.vocalIntentAnalysis,
    });
  }, [analysisResult, albumAuthorityAnalysis, referenceDeltaAnalysis]);

  const finishLoopAnalysis = useMemo(() => {
    if (!analysisResult) return null;
    return analyzeFinishLoop({
      sessionNarrative: analysisResult.sessionNarrativeAnalysis,
      consequence: analysisResult.perceptualConsequenceAnalysis,
      album: albumAuthorityAnalysis,
      referenceDelta: referenceDeltaAnalysis,
      phaseCMastering: analysisResult.phaseCMasteringAnalysis,
      lowEnd: analysisResult.lowEndAnalysis,
      vocalIntent: analysisResult.vocalIntentAnalysis,
      sessionFinish: sessionFinishAuthorityAnalysis,
    });
  }, [analysisResult, albumAuthorityAnalysis, referenceDeltaAnalysis, sessionFinishAuthorityAnalysis]);

  const albumBatchPlan = useMemo(() => {
    if (!batchState.profile || cohesionTracks.length === 0) return null;
    return batchMasterService.buildHarmonizePlan(cohesionTracks, batchState.profile, preservationMode);
  }, [batchState.profile, cohesionTracks, preservationMode]);

  // Read the engine at click time. This was a memo keyed on processedMetrics, which the one-tap presets
  // never set, so after "Make it loud" the Export buttons here still wrote the untouched original.
  const getCurrentExportBuffer = useCallback(
    () => audioEngine.getProcessedBuffer() ?? originalBuffer ?? audioEngine.getBuffer(),
    [originalBuffer],
  );

  const downloadJsonFile = useCallback((fileName: string, payload: unknown) => {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleExportCurrentMaster = useCallback(async (format: 'wav' | 'mp3') => {
    const buffer = getCurrentExportBuffer();
    if (!buffer) {
      showNotification('Load a track first before exporting masters.', 'info', 2400);
      return;
    }

    try {
      const blob = format === 'mp3'
        ? await encoderService.exportAsMp3(buffer, 320)
        : await encoderService.exportAsWav(buffer);
      const fileName = `${(currentFileName || 'echo-master').replace(/\.[^.]+$/, '')}-master.${format}`;
      const result = await downloadAudioWithManifest({
        audioBlob: blob,
        audioFileName: fileName,
        creatorId: 'human:master-export',
      });
      setLatestExportVerification({
        fileName: result.audioFileName,
        manifestHash: result.signedManifest.manifestHash,
        signature: result.signedManifest.signature,
        signedAt: result.signedManifest.signedAt,
      });
      showNotification(`Exported ${fileName} with signed provenance.`, 'success', 3000);
    } catch (error) {
      showNotification(`Master export failed: ${(error as Error).message}`, 'error', 3600);
    }
  }, [getCurrentExportBuffer, currentFileName, showNotification]);

  // "Download your song" gives you what you are hearing. After a one-tap preset that is the timeline render
  // (signed, same as before). After Improve My Mix or Quick Polish the engine holds a different processed
  // file, which the timeline export never contained, so that file is what downloads.
  const handleDownloadYourSong = useCallback(() => {
    const processed = audioEngine.getProcessedBuffer();
    // processed is null after Undo back to the original, while the timeline still holds the last one-tap result.
    if ((processed && processed !== masteredPreviewBufferRef.current) || (!processed && masteredPreviewBufferRef.current)) {
      void handleExportCurrentMaster('wav');
      return;
    }
    void handleTimelineExportOffline();
  }, [handleExportCurrentMaster, handleTimelineExportOffline]);

  const handleExportAltLoudnessVariants = useCallback(async () => {
    const buffer = getCurrentExportBuffer();
    if (!buffer) {
      showNotification('Load a track first before exporting variants.', 'info', 2400);
      return;
    }

    try {
      const baseName = (currentFileName || 'echo-master').replace(/\.[^.]+$/, '');
      for (const variant of LOUDNESS_VARIANT_SPECS) {
        const variantBuffer = cloneBufferWithGain(buffer, variant.gainDb);
        const blob = await encoderService.exportAsWav(variantBuffer);
        const fileName = resolveVariantFilename(baseName, variant);
        await downloadAudioWithManifest({
          audioBlob: blob,
          audioFileName: fileName,
          creatorId: 'human:delivery-pack',
        });
      }
      showNotification('Exported loudness variants with signed manifests.', 'success', 3200);
    } catch (error) {
      showNotification(`Variant export failed: ${(error as Error).message}`, 'error', 3600);
    }
  }, [getCurrentExportBuffer, currentFileName, showNotification]);

  const handleExportComplianceReport = useCallback(() => {
    const report = {
      exportedAt: new Date().toISOString(),
      trackName: currentFileName || 'Current Track',
      finishLoop: finishLoopAnalysis,
      albumAuthority: albumAuthorityAnalysis,
      referenceDelta: referenceDeltaAnalysis,
      sessionFinish: sessionFinishAuthorityAnalysis,
      phaseCMastering: analysisResult?.phaseCMasteringAnalysis,
      narrative: analysisResult?.sessionNarrativeAnalysis,
      consequence: analysisResult?.perceptualConsequenceAnalysis,
      batch: {
        profile: batchState.profile,
        tracks: cohesionTracks,
        plan: albumBatchPlan,
        progress: batchState.progress,
      },
    };
    downloadJsonFile(`${(currentFileName || 'echo-release').replace(/\.[^.]+$/, '')}-compliance.json`, report);
    showNotification('Exported compliance report.', 'success', 2200);
  }, [analysisResult, albumAuthorityAnalysis, albumBatchPlan, batchState.profile, batchState.progress, cohesionTracks, currentFileName, downloadJsonFile, finishLoopAnalysis, referenceDeltaAnalysis, sessionFinishAuthorityAnalysis, showNotification]);

  useEffect(() => {
    if (!normalizedCurrentTrackName || typeof displayTelemetry?.humanIntentIndex !== 'number') return;
    setCohesionTracks(prev => {
      let changed = false;
      const next = prev.map(track => {
        if (track.trackName !== normalizedCurrentTrackName) return track;
        if (track.humanIntentIndex === displayTelemetry.humanIntentIndex) return track;
        changed = true;
        return { ...track, humanIntentIndex: displayTelemetry.humanIntentIndex };
      });
      if (!changed) return prev;
      updateAlbumCohesion(next);
      return next;
    });
  }, [displayTelemetry?.humanIntentIndex, normalizedCurrentTrackName, updateAlbumCohesion]);

  const settingsPanel = showSettings && (
        <Suspense fallback={null}>
          <SettingsPanel
            onClose={() => setShowSettings(false)}
            engineMode={engineMode}
            setEngineMode={setEngineMode}
            onReplayFriendlyTour={handleReplayFriendlyTour}
            accPolicyTemplate={accPolicyTemplate}
            setAccPolicyTemplate={setAccPolicyTemplate}
            onResetToOriginal={handleResetToOriginal}
            appVersion={appVersion}
            themeMode={themeMode}
            setThemeMode={setThemeMode}
            networkSettings={networkSettings}
            setNetworkSettings={setNetworkSettings}
            onCopyDebugInfo={copyDebugInfo}
            onShowEvidenceLab={() => {
              setShowSettings(false);
              setShowPackEntry(false);
              setShowEvidenceLab(true);
            }}
            onClearDebugInfo={() => {
              debugTelemetryService.clearErrors();
              showNotification('Debug log cleared', 'success', 2000);
            }}
          />
        </Suspense>
      );

  if (showPackEntry) {
    const stopPackJobs = () => {
      packRecipeSerial.current++;
      packRecipeId.current=null;
      setPackWorking(false);
      setPackRecipe(null);
      setPackError(null);
    };
    const leaveRisk=()=>packMode==='CREATOR'&&packMakeGuard.current.hasTakes?'Unsaved takes in this tab will be lost.':packMode==='AI_STUDIO'&&packVoiceGuard.current.unsaved?'This voice recording has not been saved.':packMode==='MULTI'&&packMixStems.length?'Unsaved mix adjustments will be lost. Your original files stay on your device.':null;
    const workspaceLocked=()=>packMode==='CREATOR'&&packMakeGuard.current.locked||packMode==='AI_STUDIO'&&packVoiceGuard.current.locked||packMode==='VIDEO'&&packVideoGuard.current;
    const loadPackMaster=(file:File,proceed=false)=>{
      if(file.size>50*1024*1024&&!proceed){
        setPackConfirm({id:'G20',title:'Large file warning',detail:`This source is ${(file.size/(1024*1024)).toFixed(1)} MB and may take longer to read on this device. No processing starts until you continue.`,button:'Continue with this file',run:()=>loadPackMaster(file,true)});
        return;
      }
      stopPackJobs();setPackRender(null);setPackCompareOriginal(true);void handleUploadedFiles([file]);
    };
    const navigate = (mode: WorkspaceMode, files: File[] = [],approved=false) => {
      if(mode!==packMode&&workspaceLocked())return;
      const detail=leaveRisk();
      if(mode!==packMode&&detail&&!approved){setPackConfirm({id:'G14',title:'Leave this workspace?',button:'Leave workspace',detail,run:()=>navigate(mode,files,true)});return;}
      if (packMode==='MULTI' && mode!=='MULTI') setPackMixStems([]);
      if (packMode==='SINGLE' && mode!=='SINGLE') {
        if(isTimelinePlaying)handleTimelineStop();
        stopPackJobs();
        if (isPlaying || playIntent) requestStopPlayback();
      }
      setActiveMode(mode);
      setPackMode(mode);
      setPackFiles(mode==='MULTI'?files:[]);
      if(mode==='MULTI'&&files.length)setPackMixRevision(revision=>revision+1);
      if(mode==='SINGLE'&&mode!==packMode)setPackPro(engineMode==='ADVANCED');
      if(mode==='SINGLE'&&files[0])loadPackMaster(files[0]);
    };
    const leave=(to:'home'|'live'|'restore',approved=false)=>{
      if(workspaceLocked())return;
      const risk=leaveRisk();
      const detail=risk||'Return to the studio home. Any original audio file stays on your device.';
      if(!approved&&(risk||to==='home')){
        setPackConfirm({id:to==='home'?'G19':'G14',title:to==='home'?'Return to home?':'Leave this workspace?',detail,button:to==='home'?'Return to home':'Leave workspace',run:()=>leave(to,true)});return;
      }
      if(isTimelinePlaying)handleTimelineStop();
      setPackPro(false);stopPackJobs();setPackMixStems([]);
      if(isPlaying||playIntent)requestStopPlayback();
      if(to==='home'){setPackMode(null);return;}
      setIsBooting(false);setShowPackEntry(false);
      if(to==='restore')handleRestoreSession();
    };
    const exit=()=>leave('live');
    const settings=()=>setPackSharedSection('settings');
    const openShared=(next:PackSharedSection|null)=>{
      if(next==='restore'&&!pendingSession){
        const saved=sessionManager.getSession();
        if(saved?.fileName)setPendingSession(saved);
      }
      setPackSharedSection(next);
    };
    const availableSession=pendingSession??sessionManager.getSession();
    const safeHistory=(entry:HistoryEntry)=>{
      if(packMode!=='SINGLE'||!originalBuffer||packWorking||timelineActionHistory.length>0)return false;
      const log=historyManager.getAllEntries();
      let last=log.length-1;while(last>=0&&(log[last].action!=='upload'||log[last].description.startsWith('Loaded reference:')))last--;
      return last>=0&&log[last].description==='Loaded '+currentFileName&&log.findIndex(item=>item.id===entry.id)>=last;
    };
    const tryAlbum = (files:File[]) => {
      if (isPlaying || playIntent) requestStopPlayback();
      setAlbumFiles(files);
      if (!packMode) setPackMode('SINGLE');
    };
    const openOldStudio = (mode:'SINGLE'|'MULTI', pro=false) => {
      setActiveMode(mode);
      if (mode==='SINGLE'&&pro) setEngineMode('ADVANCED');
      if (mode==='MULTI') setGeneratedStems(packMixStems);
      exit();
    };
    const approveRoles = async (files:PackRoleFile[]) => {
      const types={Instrumental:'drums','Lead vocal':'lead vocals','Double':'double vocals','Backing vocal':'backing vocals',Other:'other'};
      try {
        const loaded=await Promise.all(files.map(async ({file,role},i)=>{
          const buffer=await audioEngine.decodeFile(file);
          return {id:'pack-stem-'+Date.now()+'-'+i,name:file.name,type:types[role],buffer,metrics:audioEngine.analyzeStaticMetrics(buffer),config:{}};
        }));
        setPackMixStems(loaded);
        setPackFiles([]);
        return true;
      } catch {
        return false;
      }
    };
    const packCurrent=packRender?.source===originalBuffer ? packRender : null;
    const packResult=packCurrent?.result??null;
    const canComparePack=Boolean(packResult);
    const packSource=packCompareOriginal||!canComparePack?originalBuffer:packResult;
    const switchPackPlayback = (original:boolean) => {
      const buffer=original?originalBuffer:packResult;
      if(!buffer)return;
      const position=audioEngine.getCurrentTime();
      const resume=isPlaying||playIntent;
      audioEngine.pause();
      audioEngine.setBypass(original);
      audioEngine.setBuffer(buffer);
      audioEngine.seek(Math.min(position,buffer.duration));
      setPackCompareOriginal(original);
      if(resume) void requestStartPlayback();
    };
    const choosePackRecipe = (id:string) => {
      if (!originalBuffer || packWorking || isApplyingServiceTemplate || isTimelineDispatching) return;
      const serial=++packRecipeSerial.current;
      packRecipeId.current=id;
      setPackWorking(true);
      setPackError(null);
      // A new recipe always starts from the original. Do not stack it on the
      // last active timeline. The completed WAV remains available if this fails.
      switchPackPlayback(true);
      if (timelineActionHistory.length || isTimelinePreviewMode) {
        const originalState=createTimelineStateFromAudioBuffer(originalBuffer);
        void initializeTimelineBranchRegistry(originalState).then(()=>{
          if (packRecipeSerial.current===serial) setPackRecipe({id,serial,workspaceId:originalState.workspaceId});
        }).catch(()=>{
          if(packRecipeSerial.current!==serial)return;
          setPackWorking(false);
          setPackError('The original timeline could not be reopened. Your source is still available.');
        });
      } else {
        setPackRecipe({id,serial,workspaceId:timelineState.workspaceId});
      }
    };
    const openPackPro=()=>{if(isPlaying||playIntent)requestStopPlayback();setPackPro(true);};
    const master = appState===AppState.READY&&originalBuffer ? (packPro?
      <PackPro name={currentFileName||'Untitled song'} source={originalBuffer} result={packResult} appliedRecipe={packCurrent?.recipeId??null}
        sourcePlaying={isPlaying} sourceChanged={!packCompareOriginal&&canComparePack} sourceTime={currentPlayheadSeconds}
        onSourcePlay={handleTogglePlayback} onCompare={()=>switchPackPlayback(!packCompareOriginal)}
        onSourceSeek={seconds=>{audioEngine.seek(seconds);setCurrentPlayheadSeconds(seconds);}}
        onSimple={()=>{if(isTimelinePlaying)handleTimelineStop();setPackPro(false);}}
        onExisting={()=>openOldStudio('SINGLE',true)}
        onApply={id=>{
          if(timelineActionHistory.length&&!window.confirm('Quick recipes start from the original and replace this working arrangement. Continue?'))return;
          choosePackRecipe(id);
        }}
        busy={packWorking||isApplyingServiceTemplate||isTimelineDispatching} recipeWorking={packWorking} recipeError={packError}
        recipes={new Set(serviceTemplates.map(template=>template.templateId))}
        metrics={originalMetrics?{peak:originalMetrics.peak,rms:originalMetrics.rms,crest:originalMetrics.crestFactor}:null}
        versions={{branches:timelineBranches,active:activeTimelineBranchId,busy:isTimelineDispatching,
          index:timelineScrubIndex,count:timelineActionHistory.length,preview:isTimelinePreviewMode,
          hash:timelineHashHistory[timelineScrubIndex]||timelineOutputHash,events:timelineProvenanceEvents,
          error:timelineDispatchError,mergeError,checkout:handleTimelineCheckoutBranch,
          fork:handleTimelineBranchFromState,merge:handleTimelineMergeBranches,
          scrub:handleTimelineScrubChange,restore:handleTimelineRestoreToIndex,latest:handleTimelineJumpLatest}}
        timeline={{state:timelineState,playing:isTimelinePlaying,position:timelinePlayheadDisplaySec,
          ready:Boolean(audioPlaybackEngine),duration:audioPlaybackEngine?.getDuration()??0,busy:isTimelineDispatching,
          readOnly:isTimelinePreviewMode,exporting:isTimelineExporting,error:timelineDispatchError,
          onPlay:handleTimelinePlay,onPause:handleTimelinePause,onStop:handleTimelineStop,onSeek:handleTimelineSeek,
          onExport:()=>handleTimelineExportOffline(false),onAction:handleTimelineDispatchAction,
          sourceBuffer:id=>id===DEFAULT_TIMELINE_REGION_SOURCE_ID?originalBuffer:assetRegistry?.getDecodedBuffer(id)??null}}
        resumeGuard={<AudioResumeGuard contextState={audioContextState} playIntent={playIntent} isPlaying={isPlaying} onCancel={()=>requestStopPlayback()} onResume={async()=>{await audioEngine.getAudioContext().resume();await requestStartPlayback();}}/>}
      /> :
      <PackMasterReady name={currentFileName||'Untitled song'} source={originalBuffer} preview={packResult} artifact={packCurrent?.artifact??null} recipeId={packCurrent?.recipeId??null}
        playing={isPlaying} playingChanged={!packCompareOriginal&&canComparePack}
        canCompare={canComparePack} playhead={currentPlayheadSeconds}
        busy={packWorking||isApplyingServiceTemplate||isTimelineDispatching||showProcessingOverlay}
        workingLabel={packWorking?'Starting from the original, without stacking the last recipe.':null}
        error={packError} canDownload={Boolean(packCurrent?.artifact.audioBlob.size)}
        recipes={new Set(serviceTemplates.map(template=>template.templateId))}
        measurements={originalMetrics?{peak:originalMetrics.peak,rms:originalMetrics.rms,crest:originalMetrics.crestFactor}:null}
        onChooseResult={choosePackRecipe}
        onRetry={()=>{if(packRecipeId.current)choosePackRecipe(packRecipeId.current);}}
        onKeep={()=>{setPackError(null);}}
        onPlay={handleTogglePlayback} onPlayOriginal={()=>{switchPackPlayback(true);if(!isPlaying&&!playIntent)void requestStartPlayback();}}
        onCompare={()=>switchPackPlayback(!packCompareOriginal)}
        onSeek={seconds=>{audioEngine.seek(Math.min(packSource?.duration??seconds,seconds));setCurrentPlayheadSeconds(seconds);}}
        onEdit={openPackPro}
        onRemove={()=>setPackConfirm({id:'G18',title:'Delete current track?',detail:'This removes the source from the workspace and clears this session’s settings and history. Your original file is not deleted.',button:'Delete current track',run:()=>{stopPackJobs();setPackRender(null);void handleDeleteTrack(true);setPackCompareOriginal(true);}})}
        resumeGuard={<AudioResumeGuard contextState={audioContextState} playIntent={playIntent} isPlaying={isPlaying} onCancel={()=>requestStopPlayback()} onResume={async()=>{await audioEngine.getAudioContext().resume();await requestStartPlayback();}}/>}
      />) : null;
    const mix = packMixStems.length ? <ErrorBoundary title="Mix workspace hit an error." onReset={()=>setPackMixStems([])}>
      <Suspense fallback={<p role="status">Opening Mix a Song…</p>}>
        <MultiStemWorkspace key={'pack-mix-'+packMixRevision} initialStems={packMixStems} packDesign onPackEmpty={()=>{setPackMixStems([]);setPackFiles([]);}}/>
      </Suspense>
    </ErrorBoundary> : null;
    return (
      <CapabilityProvider authority={capabilityAuthority} appId="com.echo-sound-lab.app" processIdentity={processIdentity}>
        <PackSharedProvider value={{open:openShared,home:()=>leave('home')}}>
        {albumFiles ? <Suspense fallback={<p role="status">Opening Album Mode…</p>}><PackAlbum files={albumFiles} onExit={()=>setAlbumFiles(null)} onNavigate={mode=>{setAlbumFiles(null);navigate(mode);}} onSettings={settings}/></Suspense> : packMode==='AI_STUDIO'?<PackShell current="AI_STUDIO" context="AI Voice · Beta" screen="AI Voice" onNavigate={navigate} onSettings={settings} onExit={exit}><Suspense fallback={<p role="status">Opening AI Voice…</p>}><PackRecovery workspace="AI Voice"><PackVoice onLock={handlePackVoiceGuard}/></PackRecovery></Suspense></PackShell> : packMode==='VIDEO'?<PackShell current="VIDEO" context="Make a Video" screen="Make a Video" onNavigate={navigate} onSettings={settings} onExit={exit}><Suspense fallback={<p role="status">Opening Make a Video…</p>}><PackRecovery workspace="Make a Video"><MakeVideo packDesign onPackLock={handlePackVideoGuard}/></PackRecovery></Suspense></PackShell> : packMode==='CREATOR'?<PackShell current="CREATOR" context="Make a Song" screen="Make a Song" onNavigate={navigate} onSettings={settings} onExit={exit}>
          <Suspense fallback={<p role="status">Opening Make a Song…</p>}><PackRecovery workspace="Make a Song"><CreatorMode packDesign onPackSession={state=>{packMakeGuard.current=state;}}/></PackRecovery></Suspense>
        </PackShell> : packMode ? <React.Fragment key={packMode+'-'+packMixRevision}><PackWorkspaceFlow mode={packMode}
          loading={appState===AppState.LOADING} label={currentFileName||''} loadError={packMode==='SINGLE'?timelineDispatchError:null}
          albumChecked={addNextUploadToAlbum} onAlbumChecked={()=>setAddNextUploadToAlbum(value=>!value)} onAlbum={tryAlbum}
          restoreAvailable={Boolean(availableSession?.fileName)} onRestore={()=>openShared('restore')}
          onMaster={file=>loadPackMaster(file)} onMix={approveRoles}
          onNavigate={navigate} onNavigateMixReview={files=>navigate('MULTI',files)} onSettings={settings} onExit={exit} onPro={openPackPro} isPro={packPro} onSimple={()=>setPackPro(false)}
          master={master} mix={mix} staged={packFiles}
        /></React.Fragment> : <PackEntry onSettings={settings} onExit={exit} onAlbum={tryAlbum} onEnter={navigate}/>}
        </PackSharedProvider>
        <PackShared section={packSharedSection} open={openShared} mode={engineMode}
          onMode={mode=>{setEngineMode(mode);if(packMode==='SINGLE'){if(mode==='ADVANCED')openPackPro();else setPackPro(false);}}}
          review={accPolicyTemplate} onReview={setAccPolicyTemplate} version={appVersion} session={availableSession?.fileName?availableSession:null}
          onOpenMaster={()=>navigate('SINGLE')} onHome={packMode?()=>leave('home'):undefined} onRestore={()=>{if(pendingSession){if(!workspaceLocked()){setPackSharedSection(null);leave('restore');}}}}
          onForget={handleDismissRestore} onCopyDebug={()=>void copyDebugInfo()} confirmation={packConfirm} onAsk={setPackConfirm}
          canRestoreHistory={safeHistory} onHistoryRestore={entry=>{if(safeHistory(entry)){void handleJumpToHistoryEntry(entry);setShowPackEntry(false);}}}
          chat={<Suspense fallback={<p role="status">Opening Echo Chat…</p>}><ChatInterface readOnly currentLufs={processedMetrics?.lufs?.integrated??null}
            currentTruePeak={processedMetrics?.lufs?.truePeak??null} currentTrackTitle={currentFileName||null} currentPhase={appState} hasReference={!!referenceTrack}/></Suspense>}/>
        {showAccModal&&accToken&&<Suspense fallback={<p role="status">Opening approval…</p>}><PackApproval key={accToken.token_id} packDesign isOpen={showAccModal} token={accToken} reason={accReason} onConfirm={handleAccConfirm} onDismiss={handleAccDismiss} isLoading={accIsLoading}/></Suspense>}
        <NotificationManager notifications={notifications} onDismiss={dismissNotification}/>
      </CapabilityProvider>
    );
  }

  return (
    <CapabilityProvider
      authority={capabilityAuthority}
      appId="com.echo-sound-lab.app"
      processIdentity={processIdentity}
    >
      <div className="min-h-screen bg-[#0a0c12] text-slate-300 font-sans flex flex-col pb-24 relative overflow-hidden">

      {/* Sprint 4B: Viewer Mode Banner */}
      {viewerMode && viewerSessionName && (
        <div className="fixed top-0 left-0 right-0 z-[200] bg-cyan-900/90 border-b border-cyan-500/40 px-4 py-2 flex items-center justify-between backdrop-blur-sm">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 text-cyan-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
            </svg>
            <span className="text-xs font-semibold text-cyan-200">View Only — Shared Session: "{viewerSessionName}"</span>
          </div>
          <button
            onClick={() => setViewerMode(false)}
            className="text-xs text-cyan-400 hover:text-cyan-200 underline"
          >
            Exit viewer mode
          </button>
        </div>
      )}

      {/* ===== PHASE 5: LOCKDOWN BANNER ===== */}
      {isInLockdown && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            width: '100%',
            backgroundColor: '#dc3545',
            color: 'white',
            textAlign: 'center',
            padding: '12px 0',
            fontWeight: 'bold',
            zIndex: 10000,
            boxShadow: '0 4px 12px rgba(220, 53, 69, 0.5)',
            animation: 'pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            fontSize: '16px'
          }}
        >
          <svg
            style={{ width: '20px', height: '20px' }}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
            />
          </svg>
          🔒 SYSTEM LOCKDOWN: INTEGRITY CHECK FAILED. EXECUTION DISABLED.
        </div>
      )}

      {/* Spacer for lockdown banner */}
      {isInLockdown && <div style={{ height: '60px' }} />}

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.85; }
        }
      `}</style>

      {/* Second Light OS Background */}
      <div className="fixed inset-0 pointer-events-none">
        <div className="absolute inset-0 bg-gradient-to-br from-slate-950 via-[#0a0c12] to-slate-950" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-amber-900/5 via-transparent to-transparent" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_right,_var(--tw-gradient-stops))] from-cyan-900/5 via-transparent to-transparent" />
      </div>

      {/* Processing Overlay */}
      <ProcessingOverlay
        isVisible={showProcessingOverlay}
        steps={processingSteps}
        currentStepIndex={currentStepIndex}
      />

      {/* Virtual Cursor (Ghost System) - Always rendered, z-9999 */}
      <VirtualCursor />

      {/* ===== PHASE 3: HYBRID BRIDGE TEST (debug only) ===== */}
      {showLabDebugPanels && (
        <div className="fixed bottom-4 right-4 z-40 max-w-sm">
          <Suspense fallback={null}>
            <BridgeTest />
          </Suspense>
        </div>
      )}

      {/* Second Light OS Background */}
      <div className="fixed inset-0 pointer-events-none">
        <div className="absolute inset-0 bg-gradient-to-br from-slate-950 via-[#0a0c12] to-slate-950" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-amber-900/5 via-transparent to-transparent" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_right,_var(--tw-gradient-stops))] from-cyan-900/5 via-transparent to-transparent" />
      </div>

      {/* System Bar - Second Light OS Style */}
      <header className="sticky top-0 z-50 bg-gradient-to-r from-black/90 via-slate-900/90 to-black/90 backdrop-blur-xl border-b border-white/5 shadow-[0_4px_24px_rgba(0,0,0,0.5)]">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-3">
          <div className="flex items-center justify-between gap-3">
            {/* Logo - Echo Sound Lab */}
            <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={handleLogoClick}
              className="group relative w-10 h-10 rounded-2xl flex items-center justify-center transition-all duration-200 hover:-translate-y-0.5 hover:rotate-[-1.5deg] active:scale-95 active:translate-y-[1px]"
              title="Return to Echo Sound Lab"
            >
              <span className="absolute -inset-1 rounded-[18px] bg-gradient-to-br from-amber-500/15 via-orange-400/5 to-amber-700/20 blur-md opacity-60 transition-opacity duration-300 group-hover:opacity-80" />
              <span className="absolute inset-0 rounded-2xl bg-gradient-to-br from-slate-950 to-slate-900 border border-amber-300/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]" />
              <span className="absolute inset-[3px] rounded-xl bg-[linear-gradient(145deg,#a9642f_0%,#b7723b_45%,#8d4e25_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]" />
              <span className="absolute inset-[3px] rounded-xl bg-[repeating-linear-gradient(35deg,rgba(18,14,10,0.16)_0,rgba(18,14,10,0.16)_1px,rgba(255,255,255,0.015)_1px,rgba(255,255,255,0.015)_3px)] opacity-30" />
              <span className="absolute inset-[3px] rounded-xl bg-[radial-gradient(90%_80%_at_30%_25%,rgba(255,255,255,0.18),transparent_60%)] opacity-60" />
              <img src={appLogo} alt="Echo Sound Lab Logo" className="relative w-6 h-6 object-contain drop-shadow-[0_1px_0_rgba(255,255,255,0.25)]" />
            </button>
            <div>
              <h1 className="text-sm text-white tracking-tight flex items-center gap-2 whitespace-nowrap">
                <span className="flex items-center gap-1.5">
                  <span className="font-bold">Echo</span>
                  <span className="font-normal text-slate-600">Sound Lab</span>
                </span>
                {/* phones keep the app name on one line; the studio name shows from tablet size up */}
                <span className="hidden sm:inline text-slate-600">| |</span>
                <span className="hidden sm:inline text-slate-400 font-normal -ml-0.5">VENICEAI LABS</span>
              </h1>
              <p className="text-[10px] text-orange-400 font-semibold tracking-widest uppercase mt-1">Second Light OS</p>
            </div>
            </div>

            {/* Status Indicators */}
            <div className="flex items-center gap-3 sm:gap-4 flex-wrap justify-end">
            {currentFileName && (
              // Phones keep just the delete button: it is the only way to start over with another song.
              <div className="flex items-center gap-2 bg-white/5 rounded-lg px-1 md:px-3 py-1 md:py-1.5 border border-white/5">
                <div className={`hidden md:block w-2 h-2 rounded-full ${isPlaying ? 'bg-green-500 animate-pulse' : 'bg-slate-500'}`} />
                <span className="hidden md:inline text-xs text-slate-400 truncate max-w-[150px]">{currentFileName}</span>
                <button
                  onClick={()=>void handleDeleteTrack()}
                  className="md:ml-2 p-2.5 md:p-1 rounded hover:bg-red-500/20 transition-colors group"
                  title="Delete track and start over"
                  aria-label="Delete track and start over"
                >
                  <svg className="w-3.5 h-3.5 text-slate-500 group-hover:text-red-400 transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              </div>
            )}
            {/* Engineering labels (operating mode, SSC, release and network) only in Pro mode; Simple mode stays plain. */}
            {engineMode !== 'FRIENDLY' && (
            <div
              className={`hidden sm:flex items-center gap-2 rounded-full px-3 py-1.5 border text-[10px] uppercase tracking-[0.14em] ${studioOperatingModeBadgeClass}`}
              title={studioOperatingModeSubtitle}
            >
              <span className="font-semibold">Mode:</span>
              <span className="normal-case tracking-normal">{studioOperatingModeLabel}</span>
            </div>
            )}
            {appState === AppState.READY && (
              <button
                onClick={() => setShowHistoryTimeline(true)}
                className="p-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/5 transition-all"
                title="View Processing History"
              >
                <svg className="w-5 h-5 text-slate-400 hover:text-white transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </button>
            )}
            <button
              onClick={() => setShowSettings(true)}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/5 transition-all"
              title="Settings"
            >
              <svg className="w-5 h-5 text-slate-400 hover:text-white transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </button>
            {engineMode !== 'FRIENDLY' && (
            <button
              onClick={handleOpenSSC}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/5 transition-all"
              title="SSC Observe Mode"
            >
              <svg className="w-5 h-5 text-slate-400 hover:text-white transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 11V7a4 4 0 118 0v4" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 11h14a2 2 0 012 2v7a2 2 0 01-2 2H5a2 2 0 01-2-2v-7a2 2 0 012-2z" />
              </svg>
            </button>
            )}
            {/* Ghost Demo Mode Button: hidden until the guided tour points at today's page (it waits for parts that no longer exist and always times out). */}
            {DEMO_TOUR_READY && (
            <button
              data-testid="demo-launch-button"
              onClick={() => setShowDemoMode(true)}
              className="p-2 sm:px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 hover:border-white/20 transition-all"
              title="Watch a 90-second demo"
              aria-label="Watch a 90-second demo"
            >
              <span className="flex items-center gap-1.5 text-slate-300 hover:text-white">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="w-5 h-5 sm:w-4 sm:h-4" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="9" /><path fill="currentColor" stroke="none" d="M10 8.6v6.8a.6.6 0 0 0 .9.52l5.6-3.4a.6.6 0 0 0 0-1.04l-5.6-3.4a.6.6 0 0 0-.9.52Z" /></svg>
                <span className="hidden sm:inline text-xs font-medium">Watch demo</span>
              </span>
            </button>
            )}
            {engineMode !== 'FRIENDLY' && (
            <div className="hidden lg:flex items-center gap-2 rounded-full border border-white/10 bg-slate-900/60 px-3 py-1 text-[10px] uppercase tracking-[0.14em] text-slate-300">
              <span className="font-semibold text-emerald-300">RC 1.0</span>
              <span className="text-slate-600">|</span>
              <span className="text-orange-300">Net</span>
              <span className="text-slate-400 normal-case tracking-normal">{networkSettings.ssid}</span>
              {networkSettings.proxy && <span className="text-slate-500 normal-case tracking-normal">({networkSettings.proxy})</span>}
            </div>
            )}
          </div>
          </div>

          {/* Mode Tabs (scrollable on mobile) */}
          <div className="mt-3 -mx-3 px-3 sm:mx-0 sm:px-0">
            <div className="flex items-center gap-1.5 bg-black/40 backdrop-blur-md rounded-2xl p-1.5 border border-white/5 shadow-inner overflow-x-auto no-scrollbar">
              {(['CREATOR', 'SINGLE', 'MULTI', 'AI_STUDIO', 'VIDEO'] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setActiveMode(mode)}
                  data-testid={`mode-tab-${mode.toLowerCase()}`}
                  className={`relative shrink-0 px-5 py-2 min-h-[40px] rounded-xl text-sm font-semibold transition-all duration-300 ${
                    activeMode === mode
                      ? 'text-white'
                      : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.03]'
                  }`}
                >
                  {activeMode === mode && (
                    <motion.div
                      layoutId="activeTabIndicator"
                      className="absolute inset-0 bg-gradient-to-br from-amber-500/20 to-orange-600/20 border border-amber-500/30 rounded-xl shadow-[inset_0_1px_0_rgba(255,255,255,0.1),_0_2px_10px_rgba(245,158,11,0.1)]"
                      transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
                    />
                  )}
                  <span className="relative z-10">{MODE_LABELS[mode]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      {/* Diagnostics Overlay */}
      <DiagnosticsOverlay
        isVisible={showDiagnostics}
        onClose={() => setShowDiagnostics(false)}
      />
      <SSCOverlay
        isVisible={showSSC}
        scan={sscScan}
        onClose={handleCloseSSC}
        onRefresh={handleRefreshSSC}
      />

      {lastImportedSessionSummary && !showRestoreDialog && (
        <div className="mx-auto mt-4 max-w-7xl px-3 sm:px-6">
          <div className="rounded-2xl border border-cyan-400/20 bg-cyan-500/[0.04] px-4 py-3 text-xs text-cyan-100 shadow-[0_8px_24px_rgba(0,0,0,0.18)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-cyan-50">
                Imported session cached: {lastImportedSessionSummary.fileName}
              </p>
              <p className="text-cyan-100/80">
                {lastImportedSessionSummary.sourceLabel}
              </p>
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-cyan-100/75">
              <span>{lastImportedSessionSummary.canRestoreAudioLess ? 'Audio-less restore ready' : 'Audio re-upload required'}</span>
              {lastImportedSessionSummary.engineSummary && (
                <span>
                  {lastImportedSessionSummary.engineSummary.masteringQualityMode} · {lastImportedSessionSummary.engineSummary.recommendedRenderPath} · Chain {lastImportedSessionSummary.engineSummary.chainSignature ?? 'unbuilt'} · {lastImportedSessionSummary.engineSummary.noteCount} notes
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {lastImportedStemBundleSummary && (
        <div className="mx-auto mt-4 max-w-7xl px-3 sm:px-6">
          <div className="rounded-2xl border border-emerald-400/20 bg-emerald-500/[0.05] px-4 py-3 text-xs text-emerald-100 shadow-[0_8px_24px_rgba(0,0,0,0.18)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-emerald-50">
                Multi-file import ready: {lastImportedStemBundleSummary.rootName}
              </p>
              <p className="text-emerald-100/80">
                {lastImportedStemBundleSummary.sourceApp}
              </p>
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-emerald-100/75">
              <span>{lastImportedStemBundleSummary.audioFileCount} audio files</span>
              <span>{lastImportedStemBundleSummary.beatCount} beat candidate(s)</span>
              <span>{lastImportedStemBundleSummary.vocalCount} vocal candidate(s)</span>
              <span>{lastImportedStemBundleSummary.referenceCount} reference candidate(s)</span>
            </div>
            {lastImportedStemBundleSummary.warnings.length > 0 && (
              <p className="mt-2 text-emerald-100/70">
                {lastImportedStemBundleSummary.warnings.join(' • ')}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Session Restore Dialog */}
      {showRestoreDialog && pendingSession && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="bg-slate-900 rounded-3xl border border-slate-700/50 shadow-[8px_8px_24px_#000000,-4px_-4px_12px_#0f1828] p-8 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-12 h-12 rounded-2xl bg-slate-800 border border-orange-500/30 flex items-center justify-center shadow-[inset_2px_2px_4px_#050710,inset_-2px_-2px_4px_#0f1828]">
                <svg className="w-6 h-6 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-200 uppercase tracking-wide">Restore Session?</h3>
                <p className="text-xs text-slate-500 uppercase tracking-wider">{sessionManager.getTimeSinceLastSave()}</p>
              </div>
            </div>

            <div className="bg-slate-800/50 rounded-2xl p-5 mb-4 border border-slate-700/30">
              <p className="text-xs text-slate-500 mb-3 uppercase tracking-wider font-bold">Previous session found:</p>
              <p className="text-orange-400 font-medium truncate mb-2">{pendingSession.fileName}</p>
              <p className="text-xs text-slate-400">
                Mode: {pendingSession.activeMode} <span className="text-slate-600">//</span> {pendingSession.appliedSuggestionIds.length} suggestions applied
              </p>
              {pendingSession.importContext && (
                <p className="mt-2 text-xs text-cyan-300">
                  Source: {pendingSession.importContext.sourceLabel}
                </p>
              )}
              {pendingSession.importContext?.engineSummary && (
                <p className="mt-2 text-xs text-slate-300">
                  Engine: {pendingSession.importContext.engineSummary.masteringQualityMode} · {pendingSession.importContext.engineSummary.recommendedRenderPath} · Chain {pendingSession.importContext.engineSummary.chainSignature ?? 'unbuilt'} · {pendingSession.importContext.engineSummary.noteCount} notes
                </p>
              )}
            </div>

            <p className="text-xs text-slate-500 mb-6 uppercase tracking-wider">
              {pendingSession.importContext?.canRestoreAudioLess
                ? 'Your session state will be restored from the imported package. Re-upload audio only if you want to continue editing the source file.'
                : 'Your DSP settings will be restored. You\'ll need to re-upload the audio file.'}
            </p>

            <div className="flex gap-3">
              <button
                onClick={handleDismissRestore}
                className="flex-1 px-5 py-3 bg-slate-800/50 hover:bg-slate-700 rounded-xl text-slate-300 text-xs font-bold uppercase tracking-wider transition-all border border-slate-700/50 hover:border-slate-600 shadow-[3px_3px_6px_#050710,-3px_-3px_6px_#0f1828] active:shadow-[inset_2px_2px_4px_#050710,inset_-2px_-2px_4px_#0f1828]"
              >
                Start Fresh
              </button>
              <button
                onClick={handleRestoreSession}
                className="flex-1 px-5 py-3 bg-slate-900 text-orange-400 rounded-xl shadow-[4px_4px_12px_rgba(0,0,0,0.5),_1px_1px_3px_rgba(255,255,255,0.03)] hover:shadow-[6px_6px_16px_rgba(0,0,0,0.6),_2px_2px_4px_rgba(255,255,255,0.04)] hover:text-orange-300 active:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02)] active:translate-y-[1px] text-xs font-bold uppercase tracking-wider transition-all"
              >
                Restore
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Track Accent Line */}
      {appState === AppState.IDLE && activeMode === 'SINGLE' && (
        <div className="w-full h-[2px] bg-gradient-to-r from-orange-500/80 via-orange-400/60 to-orange-500/80 shadow-[0_0_12px_rgba(249,115,22,0.45)]" />
      )}

      {/* Main Content Area */}
      {/* On phones the bottom padding lets the last controls scroll clear of the floating Simple/Pro button. */}
      <main className="flex-1 p-3 pb-24 sm:p-6 flex flex-col items-center relative z-10">

      {/* Upload Screen - Second Light OS Glass Card */}
      {appState === AppState.IDLE && activeMode === 'SINGLE' && (
        <div className="mt-10 sm:mt-20 w-full max-w-4xl">
          <section className="mb-12 text-center">
            <h1 className="text-4xl sm:text-5xl md:text-7xl font-semibold tracking-[-0.04em] text-slate-100 leading-[0.95]">
              Make your song sound finished.
            </h1>
            <p className="mt-4 text-base md:text-lg text-slate-400 font-medium">
              Add your song. We make it loud, clean and ready to release.
            </p>
            <div className="mt-7 flex items-center justify-center gap-3 md:gap-4 text-sm text-slate-500">
              <span>Add your song</span>
              <span className="text-slate-700">•</span>
              <span>Pick a result</span>
              <span className="text-slate-700">•</span>
              <span>Download it</span>
            </div>
          </section>
          <label id="studio-upload-card" data-testid="studio-upload-card" className="relative cursor-pointer group block" title="Drop your song here, or tap to choose it.">
            {/* Glass card */}
            <div className="relative bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-3xl p-7 sm:p-10 md:p-16 border-[0.5px] border-orange-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.1)] hover:border-orange-500/40 hover:shadow-[inset_4px_4px_12px_rgba(0,0,0,0.6),inset_-2px_-2px_8px_rgba(255,255,255,0.02)] active:shadow-[inset_6px_6px_16px_rgba(0,0,0,0.7),inset_-2px_-2px_6px_rgba(255,255,255,0.01)] active:translate-y-[4px] transition-all duration-200">

            <div className="relative z-10 text-center">
              {/* Icon */}
              <div className="w-14 h-14 sm:w-20 sm:h-20 mx-auto mb-6 rounded-2xl bg-slate-900 border border-orange-500/30 shadow-[inset_2px_2px_4px_#050710,inset_-2px_-2px_4px_#0f1828] flex items-center justify-center group-active:translate-y-[4px] transition-transform duration-200">
                <svg className="w-10 h-10 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
                </svg>
              </div>

              <h2 className="text-2xl font-bold text-white mb-2">
                <span data-tour-target="studio-upload-title" className="inline-block">
                  {t('upload.title')}
                </span>
              </h2>
              <p className="text-sm text-slate-500">{t('upload.description')}</p>

              {/* Supported formats */}
              <div className="mt-6 flex gap-2 justify-center flex-wrap">
                {['WAV', 'MP3', 'FLAC', 'AIFF'].map(fmt => (
                  <span key={fmt} className="text-[10px] px-2 py-1 bg-white/5 rounded text-slate-500 border border-white/5 hover:border-orange-500/40 hover:text-orange-400 transition-all duration-300 cursor-default">{fmt}</span>
                ))}
              </div>
            </div>
          </div>
          <input
            data-testid="single-upload-input"
            type="file"
            multiple
            onChange={handleFileUpload}
            className="hidden"
            accept="audio/*,.wav,.wave,.mp3,.m4a,.aac,.flac,.aiff,.aif,.ogg,.caf,.alac,.json,.esl-session.json,.esl-recovery.json"
          />
        </label>

        <div className="mt-5 flex items-center justify-center">
          <button
            type="button"
            onClick={() => setAddNextUploadToAlbum((prev) => !prev)}
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] transition-colors ${
              addNextUploadToAlbum
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                : 'border-white/15 bg-white/5 text-slate-400 hover:border-orange-400/40 hover:text-orange-300'
            }`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${addNextUploadToAlbum ? 'bg-emerald-300' : 'bg-slate-500'}`} />
            This song is part of an album
          </button>
        </div>

        <section className="mt-12 grid gap-4 md:grid-cols-3">
          <article id="studio-analysis-card" className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-5">
            <p className="text-sm font-semibold text-orange-300">1</p>
            <h3 className="mt-1 text-lg font-semibold text-slate-100">Add your song</h3>
            <p className="mt-2 text-sm text-slate-400">Drop in a finished song. Your original file is never changed.</p>
          </article>
          <article id="studio-processing-card" className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-5">
            <p className="text-sm font-semibold text-orange-300">2</p>
            <h3 className="mt-1 text-lg font-semibold text-slate-100">Pick a result</h3>
            <p className="mt-2 text-sm text-slate-400">Choose one button. For example, "Get it ready to release" or "Make it loud and radio-ready".</p>
          </article>
          <article className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-5">
            <p className="text-sm font-semibold text-orange-300">3</p>
            <h3 className="mt-1 text-lg font-semibold text-slate-100">Listen and download</h3>
            <p className="mt-2 text-sm text-slate-400">Press Play to hear it. Switch A/B to compare with your original. Then press Download your song.</p>
          </article>
        </section>
      </div>
      )}

      {/* Loading State - Second Light OS */}
      {isBooting && (
        <div className="absolute inset-0 z-[100] flex items-center justify-center bg-[#050505]">
          <MachineBootSequence 
            fileName={currentFileName || 'Audio Track'} 
            onComplete={() => {
              setIsBooting(false);
              // Ensure we are in ready state if processing finished
              // `audioMetrics` is not a binding in this scope; the processed
              // metrics are what indicate processing has finished.
              if (processedMetrics) setAppState(AppState.READY);
            }} 
          />
        </div>
      )}

      {/* Main Workspace - Second Light OS */}
      {appState === AppState.READY && !isBooting && activeMode === 'SINGLE' && (
        <SessionShell
          friendlyMode={isFriendlyMode}
          downloadAction={(hasAppliedChanges || timelineActionHistory.length > 0) ? { onDownload: handleDownloadYourSong, busy: isTimelineExporting } : null}
          serviceTemplateBar={{
            templates: serviceTemplates,
            isBusy: isApplyingServiceTemplate || isTimelineDispatching,
            onApplyTemplate: handleApplyServiceTemplate,
          }}
          workspace={
            <>
          
          <div className="mb-6">
            <div className="flex justify-center gap-2 bg-slate-950/80 p-1.5 rounded-full border border-slate-800/50 shadow-[inset_2px_2px_4px_#000000,inset_-2px_-2px_4px_#0a0c12] mx-auto max-w-fit">
              {(['tape', 'rack', 'diagnostics'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveRackTab(tab)}
                  className={`px-8 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all duration-200 ${
                    activeRackTab === tab
                      ? 'bg-slate-900 text-orange-400 shadow-[inset_3px_3px_6px_#050710,inset_-3px_-3px_6px_#0f1828] border border-orange-500/30'
                      : 'bg-transparent text-slate-500 hover:text-slate-300'
                  }`}
                >
                  {tab === 'tape' ? 'TAPE' : tab === 'rack' ? 'HARDWARE RACK' : 'DIAGNOSTICS'}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: activeRackTab === 'tape' ? 'block' : 'none' }} className="w-full">

          {/* Visualizer Module */}
          <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.1)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.1),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden">
            {/* Module Header */}
            <div className="px-5 py-3 border-b border-white/5 bg-white/[0.02] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-amber-500" />
                <span className="text-xs font-medium text-slate-400 uppercase tracking-wider">{t('waveform')}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handlePlayRawAudio}
                  disabled={!originalBuffer}
                  title={!originalBuffer ? 'Load audio first to audition the raw file.' : 'Listen to the original unprocessed audio.'}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                    !originalBuffer
                      ? 'bg-white/5 text-slate-600 border border-white/5 cursor-not-allowed opacity-50'
                      : 'bg-green-500/20 text-green-400 border border-green-500/30 hover:border-green-500/50'
                  }`}
                >
                  RAW
                </button>
                <button
                  data-tour-target="studio-ab-toggle"
                  onClick={handleToggleAB}
                  disabled={!hasAppliedChanges}
                  title={!hasAppliedChanges ? 'Apply a change first to compare original vs processed.' : 'Toggle original vs processed audio.'}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                    !hasAppliedChanges
                      ? 'bg-white/5 text-slate-600 border border-white/5 cursor-not-allowed opacity-50'
                      : isAbComparing
                        ? 'bg-cyan-500/20 text-cyan-400 border border-cyan-500/30'
                        : 'bg-orange-500/20 text-orange-300 border border-orange-500/30 hover:border-orange-500/50'
                  }`}
                >
                  {!hasAppliedChanges ? t('ab.noChanges') : isAbComparing ? t('ab.original') : t('ab.processed')}
                </button>
              </div>
            </div>

            {/* Visualizer Content */}
            <div className="p-5 relative">
              <Visualizer
                isPlaying={isPlaying}
                currentTime={currentPlayheadSeconds}
                buffer={isAbComparing ? originalBuffer : audioEngine.getProcessedBuffer() ?? originalBuffer}
                onSeek={(time) => audioEngine.seek(time)}
                onPlayheadUpdate={setCurrentPlayheadSeconds}
              />
              <AudioResumeGuard
                contextState={audioContextState}
                playIntent={playIntent}
                isPlaying={isPlaying}
                onCancel={() => requestStopPlayback()}
                onResume={async () => {
                  // Explicit user gesture recovery (iOS/Safari).
                  try {
                    await audioEngine.getAudioContext().resume();
                  } catch (error) {
                    console.warn('[App] AudioContext.resume() failed', error);
                  }
                  await requestStartPlayback();
                }}
              />
            </div>

            {/* Compact LUFS Stats Bar: real BS.1770 readings. Shows the processed (B) result once one exists
                and the original while A/B is on the original, so the numbers match what you hear. */}
            {(() => {
              const measuringProcessed = meterReadout.measuringMastered && !isAbComparing;
              const showMastered = Boolean(meterReadout.mastered) && !isAbComparing;
              const reading = measuringProcessed ? null : showMastered ? meterReadout.mastered : meterReadout.original;
              return (
                <div className="px-5 pb-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs" data-testid="meter-readout">
                  <div className="flex items-center gap-1">
                    <span className={`font-bold uppercase ${showMastered ? 'text-emerald-400' : 'text-slate-500'}`}>
                      {measuringProcessed ? 'Measuring…' : showMastered ? 'Processed' : 'Original'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500 font-bold uppercase">LUFS:</span>
                    <span className="font-mono font-bold text-orange-400">{formatMeter(reading?.lufs)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500 font-bold uppercase">True Peak:</span>
                    <span className={`font-mono font-bold ${reading && reading.truePeak > -1 ? 'text-red-400' : 'text-slate-300'}`}>{formatMeter(reading?.truePeak)} dBTP</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500 font-bold uppercase">LU Range:</span>
                    <span className="font-mono font-bold text-slate-300">{formatMeter(reading?.lra)} LU</span>
                  </div>
                </div>
              );
            })()}
          </div>

          
          </div>
          <div style={{ display: activeRackTab === 'diagnostics' ? 'block' : 'none' }} className="w-full space-y-6">

          {/* Sonic Analysis - Above Advanced Tools */}
          <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden p-5">
            <div className="flex items-center gap-3 mb-6">
              <h2 className="text-xl font-bold text-slate-200">Sonic Analysis</h2>
              <span className="flex-shrink-0 px-3 py-1 bg-slate-800 rounded-full text-xs font-bold text-orange-500 uppercase tracking-wide border border-slate-700">
                {analysisResult.genrePrediction || 'Unknown Genre'}
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700/50">
                <div className="text-xs text-slate-500 uppercase font-bold mb-1">Loudness (RMS)</div>
                <div className="text-lg font-mono font-bold text-slate-200">{originalMetrics!.rms.toFixed(1)} dB</div>
              </div>
              <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700/50">
                <div className="text-xs text-slate-500 uppercase font-bold mb-1">Dynamic Range</div>
                <div className="text-lg font-mono font-bold text-slate-200">{(originalMetrics!.peak - originalMetrics!.rms).toFixed(1)} dB</div>
              </div>
              <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700/50">
                <div className="text-xs text-slate-500 uppercase font-bold mb-1">Peak Level</div>
                <div className={`text-lg font-mono font-bold ${originalMetrics!.peak > -0.1 ? 'text-red-500' : 'text-slate-200'}`}>
                  {originalMetrics!.peak.toFixed(1)} dB
                </div>
              </div>
              <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700/50">
                <div className="text-xs text-slate-500 uppercase font-bold mb-1">Spectral Balance</div>
                <div className="text-lg font-mono font-bold text-slate-200">Balanced</div>
              </div>
            </div>
          </div>

          {!isFriendlyMode && (
          <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-hidden p-5">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-[10px] uppercase tracking-[0.2em] text-orange-300">Album Dashboard</p>
                <h3 className="mt-1 text-lg font-semibold text-slate-100">Intent-Measured Cohesion</h3>
                <p className="mt-1 text-sm text-slate-400">
                  Build Album DNA by toggling "Add This Upload To Album" before each upload.
                </p>
              </div>
              <button
                type="button"
                onClick={handleHarmonizeAlbum}
                disabled={!batchState.profile || cohesionTracks.length < 2}
                className="rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:border-white/15 disabled:bg-white/5 disabled:text-slate-500"
              >
                Harmonize
              </button>
            </div>

            <div className="mt-5 grid gap-4 md:grid-cols-3">
              <div className="rounded-2xl border border-white/10 bg-slate-950/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Tracks In Album</p>
                <p className="mt-2 text-2xl font-bold text-slate-100">{cohesionTracks.length}</p>
              </div>
              <div className="rounded-2xl border border-white/10 bg-slate-950/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Vibe Match (Current)</p>
                <p className="mt-2 text-2xl font-bold text-emerald-300">{currentTrackMatchScore ?? '--'}{typeof currentTrackMatchScore === 'number' ? '%' : ''}</p>
              </div>
              <div className="rounded-2xl border border-white/10 bg-slate-950/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Vibe Match (Album)</p>
                <p className="mt-2 text-2xl font-bold text-orange-300">{albumAverageMatch ?? '--'}{typeof albumAverageMatch === 'number' ? '%' : ''}</p>
              </div>
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-[0.14em] text-slate-500">
                <span>Weight</span>
                <span>{batchState.profile ? Math.round(batchState.profile.harmonicWeight * 100) : 65}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={batchState.profile ? Math.round(batchState.profile.harmonicWeight * 100) : 65}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setBatchState(prev => ({
                    ...prev,
                    profile: prev.profile
                      ? { ...prev.profile, harmonicWeight: Math.max(0, Math.min(1, value / 100)) }
                      : prev.profile,
                  }));
                }}
                className="w-full accent-orange-400"
              />
            </div>
          </div>
          )}

          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <ListeningPassCard
                listeningPassData={listeningPassData}
                llmGuidance={llmGuidance}
              />
            </Suspense>
          )}

          {/* AI Recommendations Panel - Full Width */}
          <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden">
            <Suspense fallback={shellFallback}>
              <AnalysisPanel
                engineMode={engineMode}
                analysisResult={analysisResult}
                onReferenceUpload={handleReferenceUpload}
                referenceMetrics={referenceTrack?.metrics || null}
                referenceTrack={referenceTrack}
                originalMetrics={originalMetrics}
                processedMetrics={processedMetrics}
                currentConfig={currentConfig}
                onClearReference={handleClearReference}
                isLoadingReference={isLoadingReference}
                onApplySuggestions={handleApplySuggestions}
                onImproveMyMix={handleImproveMyMix}
                onToggleSuggestion={handleToggleSuggestion}
                appliedSuggestionIds={appliedSuggestionIds}
                isProcessing={showProcessingOverlay}
                applySuggestionsError={applySuggestionsError}
                selectedSuggestionCount={selectedSuggestionCount}
                mixReadiness="in_progress"
                onRequestAIAnalysis={handleRequestAIAnalysis}
                echoReportStatus={echoReportStatus}
                onRemoveAppliedSuggestion={handleRemoveAppliedSuggestion}
                onAutoMix={handleAutoMix}
                onCancelAutoMix={handleCancelAutoMix}
                isAutoMixing={isAutoMixing}
                autoMixProgress={autoMixProgress}
                autoMixError={autoMixError}
                autoMixMode={autoMixMode}
                onFullStudioAutoMix={handleFullStudioAutoMix}
                fullStudioStatus={fullStudioStatus}
                shadowDelta={displayTelemetry?.shadowDelta}
                quantumConfidence={displayTelemetry?.quantumConfidence}
                quantumScore={displayTelemetry?.quantumScore}
                classicalScore={displayTelemetry?.classicalScore}
                humanIntentIndex={displayTelemetry?.humanIntentIndex}
                intentCoreActive={displayTelemetry?.intentCoreActive}
                preservationMode={preservationMode}
                onPreservationModeChange={setPreservationMode}
                engineVerdict={latestEngineVerdict}
                engineVerdictReason={latestEngineVerdictReason}
                debugTelemetry={debugTelemetry}
                albumAuthorityAnalysis={albumAuthorityAnalysis}
                referenceDeltaAnalysis={referenceDeltaAnalysis}
                sessionFinishAuthorityAnalysis={sessionFinishAuthorityAnalysis}
                finishLoopAnalysis={finishLoopAnalysis}
                batchState={batchState}
                cohesionTracks={cohesionTracks}
                albumBatchPlan={albumBatchPlan}
                albumCohesionProfile={batchState.profile}
                snapshotABActive={snapshotABActive}
                onQueueAlbumFinish={handleHarmonizeAlbum}
                onExportCurrentMasterWav={() => void handleExportCurrentMaster('wav')}
                onExportCurrentMasterMp3={() => void handleExportCurrentMaster('mp3')}
                onExportAltLoudnessVariants={() => void handleExportAltLoudnessVariants()}
                onExportComplianceReport={handleExportComplianceReport}
              />
            </Suspense>
          </div>

          {/* Collaboration — invite team members, share projects */}
          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <CollaborationPanel
                projectId="current-session"
                userId="user-current"
                isOwner={true}
              />
            </Suspense>
          )}

          
          </div>
          <div style={{ display: activeRackTab === 'rack' ? 'block' : 'none' }} className="w-full space-y-6">
          {/* Every rack tool is a Pro tool, so in Simple mode this tab used to open onto nothing. */}
          {isFriendlyMode && (
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 text-center" data-testid="rack-simple-note">
              <p className="text-sm font-semibold text-slate-200">The hardware rack is part of Pro mode.</p>
              <p className="mt-1 text-xs text-slate-400">Compressors, EQ, the beat studio and the full mastering chain live there.</p>
              <button
                type="button"
                onClick={() => setEngineMode('ADVANCED')}
                className="mt-4 rounded-full border border-orange-500/40 bg-orange-500/10 px-5 py-2 text-xs font-bold uppercase tracking-widest text-orange-300 hover:bg-orange-500/20"
              >
                Switch to Pro
              </button>
            </div>
          )}

          {/* Beat Creation Studio — build backing tracks from loop library */}
          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <BeatCreationPanel
                vocalBpm={beatBpm || 95}
                onBeatCreated={(beatFile) => {
                  // User created a beat, offer to mix with vocal
                  showNotification('Beat created! Drop it into Mix Combiner with your vocal to bounce the full mix.', 'success', 5000);
                }}
              />
            </Suspense>
          )}

          {/* Drum Machine — 16-step sequencer */}
          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <DrumMachinePanel
                vocalBpm={beatBpm || 95}
                onBeatCreated={(beatFile) => {
                  showNotification('Drums created! Combine with your beat and vocal in Mix Combiner.', 'success', 5000);
                }}
              />
            </Suspense>
          )}

          {/* Mix Combiner — vocal + beat → mastered stereo bounce */}
          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <MixCombinerPanel
                onMixComplete={(buffer) => {
                  // Load the mix result as the main working buffer for platform export
                  setMasteredBuffer(buffer);
                  showNotification('Mix complete — now use Platform Export Suite below to deliver to all platforms', 'success', 4000);
                }}
              />
            </Suspense>
          )}

          {/* Vocal Chain Controls — process raw vocals with artist-style presets */}
          {!isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <VocalChainControlsPanel />
            </Suspense>
          )}

          {!isFriendlyMode && (
            <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden p-1">
              <Suspense fallback={shellFallback}>
                <EngineerStylePanel
                  audioBuffer={originalBuffer}
                  onApplyStyle={handleApplyEngineerStyle}
                  isProcessing={showProcessingOverlay}
                />
              </Suspense>
            </div>
          )}

          {!isFriendlyMode && (
            <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden">
              <Suspense fallback={shellFallback}>
                <EchoReportPanel
                  echoReport={echoReport}
                  onApplyEchoAction={handleApplyEchoAction}
                  isProcessing={showProcessingOverlay}
                  echoActionStatus={echoActionStatus}
                  echoActionError={echoActionError}
                  revisionLog={revisionLog}
                  onRevertRevision={async () => {}}
                  onShowRevisionLogModal={() => {}}
                  echoReportStatus={echoReportStatus}
                  onRetryEchoReport={handleGenerateEchoReport}
                  onShowSystemCheck={() => {}}
                  onCopyDebugLog={async () => {}}
                  referenceTrackName={referenceTrack?.name}
                  beforeMetrics={originalMetrics}
                  afterMetrics={processedMetrics}
                  trackName={currentFileName}
                  processedConfig={currentConfig}
                />
              </Suspense>
            </div>
          )}

          {/* Industry Benchmark Panel — how does this mix stack up against famous releases? */}
          {originalMetrics && !isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <IndustryBenchmarkPanel
                metrics={processedMetrics ?? originalMetrics}
                lufs={(processedMetrics ?? originalMetrics).lufs?.integrated ?? null}
                genre={detectedGenre}
                stereoWidth={((processedMetrics ?? originalMetrics).advancedMetrics?.stereoWidth ?? 55) / 100}
              />
            </Suspense>
          )}

          {/* Voice Intel Card — vocal analysis results + auto-applied DSP config */}
          {vocalAnalysisResult && !isFriendlyMode && (
            <React.Suspense fallback={null}>
              {React.createElement(
                React.lazy(() => import('./components/VoiceIntelCard').then(m => ({ default: m.VoiceIntelCard }))),
                {
                  analysis: vocalAnalysisResult,
                  isApplied: vocalAnalysisApplied,
                  onApply: () => {
                    if (vocalAnalysisResult?.config) {
                      setCurrentConfig(vocalAnalysisResult.config);
                      audioEngine.applyProcessingConfig(vocalAnalysisResult.config);
                      setVocalAnalysisApplied(true);
                    }
                  },
                  onDismiss: () => setVocalAnalysisResult(null),
                }
              )}
            </React.Suspense>
          )}

          {/* Reference Compare Panel — load a reference track to see spectral + FX delta */}
          {originalMetrics && !isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <ReferenceComparePanel
                userBuffer={audioEngine.getProcessedBuffer() ?? originalBuffer}
                onApplyConfig={(config, explanations) => {
                  setCurrentConfig(prev => ({ ...prev, ...config }));
                  audioEngine.applyProcessingConfig(config);
                  showNotification(
                    `Reference FX applied — ${explanations[0] ?? 'config updated'}`,
                    'success',
                    3000,
                  );
                }}
              />
            </Suspense>
          )}

          {/* Grammy Master Panel — below Echo Report, full mastering chain */}
          {originalMetrics && !isFriendlyMode && (
            <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,191,36,0.12)] transition-shadow duration-300 overflow-hidden">
              <Suspense fallback={shellFallback}>
                <GrammyMasterPanel
                  audioBuffer={audioEngine.getProcessedBuffer() ?? originalBuffer}
                  originalMetrics={originalMetrics}
                  isProcessing={showProcessingOverlay}
                  detectedGenre={detectedGenre}
                  onMasterComplete={(masteredArrayBuffer, grammyResult) => {
                    void (async () => {
                      try {
                        const ctx = new AudioContext();
                        const decoded = await ctx.decodeAudioData(masteredArrayBuffer.slice(0));
                        setMasteredBuffer(decoded);
                        // Build Mix Intelligence data from all pipeline results
                        const { lufsMeteringService } = await import('./services/lufsMetering');
                        const mastLufs = await lufsMeteringService.calculateIntegratedLUFS(decoded);
                        setMixIntelData({
                          fileName: currentFileName ?? undefined,
                          genre: detectedGenre,
                          vocalAnalysis: vocalAnalysisResult,
                          grammyResult,
                          masteredLufs: mastLufs,
                          originalLufs: originalMetrics?.integratedLufs ?? null,
                          processedAt: new Date(),
                        });
                        setShowMixIntel(true);
                        // Build mastering certificate
                        const gradeStr = grammyResult?.gradeLabel ?? '';
                        const GRADE_EMOJIS: Record<string, string> = {
                          Platinum: '💿', Gold: '🥇', 'A+': '⭐', A: '🎖',
                          'B+': '🎵', B: '🎤', C: '🎙',
                        };
                        const emoji = Object.entries(GRADE_EMOJIS).find(([k]) => gradeStr.includes(k))?.[1] ?? '🎛';
                        setCertificateData({
                          trackName: currentFileName ?? 'Untitled',
                          gradeLabel: gradeStr || 'Mastered',
                          gradeEmoji: emoji,
                          lufs: mastLufs,
                          truePeak: grammyResult?.metrics?.truePeakDbfs,
                          genre: detectedGenre ?? undefined,
                          engine: (grammyResult as unknown as { __engine?: 'python' | 'browser' }).__engine ?? 'browser',
                          date: new Date(),
                          dynamicRange: grammyResult?.metrics?.lra,
                        });
                        setShowCertificate(true);
                      } catch {
                        setMasteredBuffer(audioEngine.getProcessedBuffer() ?? originalBuffer);
                      }
                    })();
                  }}
                />
              </Suspense>
            </div>
          )}

          {/* Mastering Certificate — shareable visual grade card */}
          {showCertificate && certificateData && !isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <MasteringCertificate
                data={certificateData}
                onClose={() => setShowCertificate(false)}
              />
            </Suspense>
          )}

          {/* Mix Intelligence Report — synthesizes all analysis + Grammy result */}
          {showMixIntel && mixIntelData && !isFriendlyMode && (
            <Suspense fallback={shellFallback}>
              <MixIntelligenceReport
                data={mixIntelData}
                onClose={() => setShowMixIntel(false)}
                onExport={() => {
                  document.querySelector('[data-platform-export]')?.scrollIntoView({ behavior: 'smooth' });
                }}
              />
            </Suspense>
          )}

          {/* Platform Export Suite — appears after Grammy mastering completes */}
          {masteredBuffer && !isFriendlyMode && (
            <div data-platform-export>
              <Suspense fallback={shellFallback}>
                <PlatformExportPanel
                  masterBuffer={masteredBuffer}
                  fileName={currentFileName ?? 'master.wav'}
                />
              </Suspense>
            </div>
          )}

          {/* Processing Controls - Below Grammy Master */}
          {originalMetrics && !isFriendlyMode && (
            <div className="bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_50px_rgba(251,146,60,0.08)] transition-shadow duration-300 overflow-hidden">
              <Suspense fallback={shellFallback}>
                <ProcessingPanel
                  originalMetrics={originalMetrics}
                  processedMetrics={processedMetrics}
                  onCommit={handleCommit}
                  onConfigChange={handleConfigChange}
                  onUserInteraction={() => {
                    hasUserInitiatedProcessingRef.current = true;
                  }}
                  isCommitting={isCommitting}
                  echoReport={echoReport}
                  onToggleAB={handleToggleAB}
                  isAbComparing={isAbComparing}
                  isPlaying={isPlaying}
                  onTogglePlayback={handleTogglePlayback}
                  onExportComplete={() => setShowExportSharePrompt(true)}
                  hasAppliedChanges={hasAppliedChanges}
                  abLabel={abPanelLabel}
                  abDisabled={abDisabled}
                  eqSettings={eqSettings}
                  setEqSettings={setEqSettings}
                  dynamicEq={dynamicEq}
                  setDynamicEq={setDynamicEq}
                />
              </Suspense>
            </div>
          )}

            </div>
            </>
          }
          timelineShell={
            appState === AppState.READY ? (
              !studioEngine.isReady ? studioEngineFallback : (
              <Suspense fallback={shellFallback}>
                <TimelineShell
                  branchSelectorProps={{
                    branches: timelineBranches,
                    activeBranchId: activeTimelineBranchId,
                    isBusy: isTimelineDispatching,
                    onCheckout: handleTimelineCheckoutBranch,
                    onOpenMerge: () => {
                      setMergeError(null);
                      setShowMergeModal(true);
                    },
                  }}
                  branchComparePanelProps={{
                    branches: timelineBranches,
                    activeBranchId: activeTimelineBranchId,
                    compareBranchId: null, // Hardcoded for now unless you have state for it
                    activeState: timelineState,
                    compareState: null,
                    activeHash: timelineOutputHash,
                    compareHash: null,
                    onSelectCompareBranch: () => {}, // Provide real handler if available
                  }}
                  transportBarProps={{
                    isPlaying: isTimelinePlaying,
                    currentTimeSec: timelinePlayheadDisplaySec,
                    durationSec: audioPlaybackEngine?.getDuration() ?? 0,
                    isBusy: isTimelineDispatching,
                    isExporting: isTimelineExporting,
                    onPlay: () => {
                      void handleTimelinePlay();
                    },
                    onPause: handleTimelinePause,
                    onStop: handleTimelineStop,
                    onSeek: handleTimelineSeek,
                    onExportWav: () => {
                      void handleTimelineExportOffline();
                    },
                  }}
                  historyScrubberProps={{
                    totalSteps: timelineActionHistory.length,
                    currentIndex: timelineScrubIndex,
                    currentHash: timelineHashHistory[timelineScrubIndex] || timelineOutputHash,
                    isPreviewMode: isTimelinePreviewMode,
                    canBranchFromState: isTimelinePreviewMode,
                    isBusy: isTimelineDispatching,
                    hydrationDurationMs: timelineHydrationMetrics?.durationMs,
                    replayedActionCount: timelineHydrationMetrics?.replayedActionCount,
                    fromSnapshotIndex: timelineHydrationMetrics?.fromSnapshotIndex,
                    events: timelineProvenanceEvents,
                    onChangeIndex: handleTimelineScrubChange,
                    onJumpLatest: handleTimelineJumpLatest,
                    onRestoreToIndex: handleTimelineRestoreToIndex,
                    onBranchFromState: handleTimelineBranchFromState,
                  }}
                  timelineWorkspaceProps={{
                    timelineState,
                    outputStateHash: timelineOutputHash,
                    isDispatching: isTimelineDispatching,
                    isReadOnly: isTimelinePreviewMode || isTimelineDispatching,
                    dispatchError: timelineDispatchError,
                    onDispatchAction: handleTimelineDispatchAction,
                    isGeneratingIntent: isTimelineIntentGenerating,
                    onGenerateIntent: handleTimelineGenerateIntent,
                    isTransportPlaying: isTimelinePlaying,
                    getTransportPlayheadSeconds: getTimelinePlayheadSeconds,
                    transportTick: timelineTransportTick,
                  }}
                />
              </Suspense>
              )
            ) : null
          }
        />
      )}

      {/* Multi-Stem Mode */}
      {activeMode === 'MULTI' && (
        <div className="w-full max-w-6xl bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-hidden">
          <ErrorBoundary
            title="Stems workspace hit an error."
            onReset={() => setWorkspaceNonce((p) => ({ ...p, MULTI: p.MULTI + 1 }))}
          >
            <React.Suspense fallback={<div className="p-6 text-slate-400 text-sm">Loading Stems…</div>}>
              <MultiStemWorkspace key={`multi-${workspaceNonce.MULTI}`} initialStems={generatedStems || undefined} />
            </React.Suspense>
          </ErrorBoundary>
        </div>
      )}

      {/* AI Studio Mode */}
      {activeMode === 'AI_STUDIO' && (
        <div className="w-full max-w-6xl bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-hidden">
          <ErrorBoundary
            title="AI Studio hit an error."
            onReset={() => setWorkspaceNonce((p) => ({ ...p, AI_STUDIO: p.AI_STUDIO + 1 }))}
          >
            <React.Suspense fallback={<div className="p-6 text-slate-400 text-sm">Loading AI Studio…</div>}>
              <AIStudio
                key={`ai-${workspaceNonce.AI_STUDIO}`}
                onSongGenerated={handleSongGenerated}
                onSongOpenSingleTrack={handleSongOpenSingleTrack}
                audioPlaybackEngine={audioPlaybackEngine}
              />
            </React.Suspense>
          </ErrorBoundary>
        </div>
      )}

      {/* Video Engine Mode */}
      {activeMode === 'CREATOR' && (
        <React.Suspense fallback={<div className="flex items-center justify-center h-64 text-slate-500 text-sm">Loading Creator Mode...</div>}>
          <CreatorMode />
        </React.Suspense>
      )}

      {activeMode === 'VIDEO' && (
        <div className="w-full max-w-6xl bg-gradient-to-br from-white/[0.08] to-white/[0.02] backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-hidden">
          <ErrorBoundary
            title="Making the video hit a problem."
            onReset={() => setWorkspaceNonce((p) => ({ ...p, VIDEO: p.VIDEO + 1 }))}
          >
            <React.Suspense fallback={<div className="p-6 text-slate-400 text-sm">Loading…</div>}>
              <MakeVideo key={`video-${workspaceNonce.VIDEO}`} />
            </React.Suspense>
          </ErrorBoundary>
        </div>
      )}

      </main>

      <StudioCoachmarkTour
        isVisible={showFriendlyTour}
        stepIndex={friendlyTourStep}
        steps={friendlyTourSteps}
        onBack={handleFriendlyTourBack}
        onNext={handleFriendlyTourNext}
        onSkip={dismissFriendlyTour}
        reservedBottomPx={cornerUiOffsetPx}
      />

      <FeedbackButton onClick={() => {}} />

      {/* Mode Switcher - Always Visible */}
      <div
        className="esl-floating-chrome fixed left-3 sm:left-6 z-50 flex gap-2 items-center"
        style={{ bottom: `calc(${isPhone ? 12 : 24}px + var(--esl-safe-bottom, 0px) + ${cornerUiOffsetPx}px)` }}
      >
        <div className="flex gap-3 items-center group/mode-switcher">
          <button
            data-testid="engine-mode-toggle"
            aria-label={engineMode === 'FRIENDLY' ? 'Simple mode. Tap to switch to Pro.' : 'Pro mode. Tap to switch to Simple.'}
            onClick={() => {
              const newMode = engineMode === 'FRIENDLY' ? 'ADVANCED' : 'FRIENDLY';
              setEngineMode(newMode);
            }}
            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full shadow-[4px_4px_12px_rgba(0,0,0,0.5),_1px_1px_3px_rgba(255,255,255,0.03)] transition-all flex items-center justify-center group relative ${
              engineMode === 'ADVANCED' ? 'bg-slate-900 text-green-500 hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02),_0_0_25px_rgba(34,197,94,0.05)]' : 'bg-slate-900 text-blue-400 hover:text-green-400 hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02),_0_0_25px_rgba(34,197,94,0.05)]'
            } active:shadow-[inset_3px_3px_8px_rgba(0,0,0,0.9)] active:translate-y-[1px]`}
          >
            {engineMode === 'FRIENDLY' ? (
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            ) : (
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            )}

            {/* Tooltip on hover */}
            <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3 px-3 py-3 bg-slate-900/95 backdrop-blur-xl rounded-lg border border-slate-700/50 shadow-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-200 whitespace-nowrap z-50 text-left">
              <p className="text-xs text-slate-200 font-medium leading-relaxed">
                {engineMode === 'FRIENDLY' ? (
                  <>
                    <span className="font-bold text-blue-400">Simple</span>
                    <br />
                    <span className="text-slate-400">Fixes problems for you. Tap to switch to Pro.</span>
                  </>
                ) : (
                  <>
                    <span className="font-bold text-green-400">Pro</span>
                    <br />
                    <span className="text-slate-400">Fixes problems and adds effects. Tap to switch to Simple.</span>
                  </>
                )}
              </p>
              {/* Tooltip arrow */}
              <div className="absolute right-full top-1/2 -translate-y-1/2 w-2 h-2 bg-slate-900/95 border-l border-t border-slate-700/50 rotate-45" />
            </div>
          </button>
          {/* The words sit over the page on phones, so there the button says it by its icon and its label. */}
          <div className="hidden sm:block text-xs font-semibold text-slate-400">
            {engineMode === 'FRIENDLY' ? 'Simple' : 'Pro'} mode
          </div>
        </div>

        {/* Advanced Tools Button (next to mode switcher on left) */}
        {appState !== AppState.IDLE && (
          <button
            data-testid="advanced-tools-toggle"
            onClick={() => engineMode === 'ADVANCED' && setShowAdvancedTools(!showAdvancedTools)}
            disabled={engineMode === 'FRIENDLY'}
            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full shadow-[4px_4px_12px_rgba(0,0,0,0.5),_1px_1px_3px_rgba(255,255,255,0.03)] transition-all flex items-center justify-center group ${
              engineMode === 'FRIENDLY'
                ? 'bg-slate-800 text-slate-600 cursor-not-allowed opacity-50 shadow-none'
                : showAdvancedTools
                ? 'bg-slate-900 text-orange-400 hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02),_0_0_25px_rgba(249,115,22,0.06)]'
                : 'bg-slate-900 text-slate-400 hover:text-sky-400 hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02),_0_0_25px_rgba(59,130,246,0.05)]'
            } active:shadow-[inset_3px_3px_8px_rgba(0,0,0,0.9)] active:translate-y-[1px]`}
            title={engineMode === 'FRIENDLY' ? 'Switch to Advanced Mode to access character tools' : 'Advanced Tools'}
          >
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
            </svg>
          </button>
        )}

      </div>

      {/* Echo Chat Button - Right side */}
      {appState !== AppState.IDLE && (
        <button
          onClick={() => setShowEchoChat(true)}
          style={{ bottom: `calc(24px + var(--esl-safe-bottom, 0px) + ${cornerUiOffsetPx}px)` }}
          className="esl-floating-chrome fixed right-6 z-50 w-14 h-14 bg-slate-900 text-orange-400 rounded-full shadow-[4px_4px_12px_rgba(0,0,0,0.5),_1px_1px_3px_rgba(255,255,255,0.03),_0_0_20px_rgba(251,146,60,0.03)] hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),inset_-1px_-1px_3px_rgba(255,255,255,0.02),_0_0_25px_rgba(251,146,60,0.05)] hover:text-orange-300 active:shadow-[inset_3px_3px_8px_rgba(0,0,0,0.9)] active:translate-y-[1px] transition-all flex items-center justify-center group"
          title="Open Echo Chat"
        >
          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
          </svg>
        </button>
      )}

      {/* Advanced Tools Modal */}
      {showAdvancedTools && (
        <div data-testid="advanced-tools-modal" className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-slate-900 rounded-3xl border border-slate-700/50 shadow-[8px_8px_24px_#000000,-4px_-4px_12px_#0f1828] w-full max-w-5xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-slate-700/50">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-800 border border-orange-500/30 flex items-center justify-center shadow-[inset_2px_2px_4px_#050710,inset_-2px_-2px_4px_#0f1828]">
                  <svg className="w-6 h-6 text-orange-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-200 uppercase tracking-wide">Advanced Tools</h3>
                  <p className="text-xs text-slate-500 uppercase tracking-wider">Professional controls</p>
                </div>
              </div>
              <button
                data-testid="advanced-tools-close"
                onClick={() => setShowAdvancedTools(false)}
                className="w-8 h-8 rounded-lg bg-slate-800/50 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition-all flex items-center justify-center"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-auto p-6 space-y-4">
              <Suspense fallback={shellFallback}>
                <EnhancedControlPanel
                  onConfigApply={handleEnhancedConfigApply}
                  onHistoryRestore={handleHistoryRestore}
                  onPluginChange={handlePluginChange}
                  currentConfig={currentConfig}
                  eqSettings={eqSettings}
                  setEqSettings={setEqSettings}
                  dynamicEq={dynamicEq}
                  setDynamicEq={setDynamicEq}
                />
              </Suspense>

              {/* Sprint 4A: MIDI Export */}
              {appState === AppState.READY && (
                <div className="pt-4 border-t border-white/10">
                  <p className="text-[10px] uppercase tracking-widest text-slate-500 mb-3">Export</p>
                  <div className="flex flex-wrap gap-3">
                    <button
                      onClick={handleExportMIDI}
                      className="px-4 py-2.5 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-300 font-semibold text-sm hover:bg-purple-500/25 transition-colors flex items-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
                      </svg>
                      Export MIDI
                    </button>
                    <button
                      onClick={handleShareSession}
                      className="px-4 py-2.5 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-semibold text-sm hover:bg-cyan-500/25 transition-colors flex items-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
                      </svg>
                      Share Session
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Echo Chat Modal */}
      {showEchoChat && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-slate-900 rounded-3xl border border-slate-700/50 shadow-[8px_8px_24px_#000000,-4px_-4px_12px_#0f1828] w-full max-w-4xl max-h-[80vh] flex flex-col overflow-hidden">
            {/* Chat Header */}
            <div className="flex items-center justify-between p-6 border-b border-slate-700/50">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-800 border border-orange-500/30 flex items-center justify-center shadow-[inset_2px_2px_4px_#050710,inset_-2px_-2px_4px_#0f1828]">
                  <svg className="w-6 h-6 text-orange-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-200 uppercase tracking-wide">Echo Chat</h3>
                  <p className="text-xs text-slate-500 uppercase tracking-wider">Ask me anything</p>
                </div>
              </div>
              <button
                onClick={() => setShowEchoChat(false)}
                aria-label="Close Echo Chat"
                title="Close Echo Chat"
                className="w-8 h-8 rounded-lg bg-slate-800/50 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition-all flex items-center justify-center"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Chat Content */}
            <div className="flex-1 overflow-hidden">
              <Suspense fallback={shellFallback}>
                <ChatInterface
                  currentLufs={processedMetrics?.lufs?.integrated ?? null}
                  currentTruePeak={processedMetrics?.lufs?.truePeak ?? null}
                  currentTrackTitle={currentFileName ? currentFileName.replace(/\.[^/.]+$/, '') : null}
                  currentPhase={appState}
                  hasReference={!!referenceTrack}
                  albumTrackCount={albumFiles?.length ?? null}
                  eliteProfile={currentConfig?.eliteProfile ?? null}
                  onRunAutoMix={handleAutoMix}
                  onRunFullStudioAutoMix={handleFullStudioAutoMix}
                  onUndo={() => {
                    const entry = historyManager.undo();
                    if (!entry) {
                      showNotification('There is no earlier processing change to undo.', 'info', 2400);
                      return false;
                    }
                    void handleHistoryRestore(entry);
                    return true;
                  }}
                  onExportMaster={handleExportCurrentMaster}
                  onOpenAdvancedControls={() => {
                    setShowEchoChat(false);
                    setShowAdvancedTools(true);
                  }}
                />
              </Suspense>
            </div>
          </div>
        </div>
      )}

      {/* Floating Controls (Play/Pause/AB) */}
      {appState === AppState.READY && !isBooting && activeMode === 'SINGLE' && (
        <FloatingControls
          isPlaying={isPlaying}
          onTogglePlayback={handleTogglePlayback}
          currentTime={currentPlayheadSeconds}
          duration={originalBuffer?.duration || 0}
          isAbComparing={isAbComparing}
          onToggleAB={handleToggleAB}
          hasAppliedChanges={hasAppliedChanges}
          abLabel={abFloatingLabel}
          abDisabled={abDisabled}
          onSeek={(time) => audioEngine.seek(time)}
        />
      )}

      {/* Floating version badge - Second Light OS */}
      <div className="esl-floating-chrome fixed bottom-4 right-4 hidden sm:flex items-center gap-2 backdrop-blur-xl bg-black/60 px-3 py-1.5 rounded-lg text-[10px] text-slate-500 border border-white/5">
        <div className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
        Second Light OS
      </div>

      {latestExportVerification && (
        <div className="fixed right-4 bottom-16 z-[70] w-[360px] max-w-[92vw] rounded-2xl border border-emerald-400/30 bg-slate-950/95 p-4 shadow-[0_12px_28px_rgba(0,0,0,0.55)] backdrop-blur-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-300">Cryptographic Provenance Verified</p>
              <h4 className="mt-1 text-sm font-semibold text-white">Signed by Echo Sound Lab</h4>
            </div>
            <button
              type="button"
              onClick={() => setLatestExportVerification(null)}
              className="text-[10px] uppercase tracking-wider text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="mt-3 space-y-1.5 rounded-xl border border-white/10 bg-white/5 p-3 text-[11px]">
            <p className="text-slate-300">
              <span className="text-slate-500 uppercase tracking-[0.12em] mr-2">File</span>
              {latestExportVerification.fileName}
            </p>
            <p className="text-slate-300 font-mono break-all">
              <span className="text-slate-500 uppercase tracking-[0.12em] mr-2 font-sans">Hash</span>
              {latestExportVerification.manifestHash.slice(0, 16)}…{latestExportVerification.manifestHash.slice(-8)}
            </p>
            <p className="text-slate-300 font-mono break-all">
              <span className="text-slate-500 uppercase tracking-[0.12em] mr-2 font-sans">Seal</span>
              {latestExportVerification.signature.slice(0, 16)}…
            </p>
            <p className="text-slate-500">
              Signed {new Date(latestExportVerification.signedAt).toLocaleTimeString()}
            </p>
          </div>
        </div>
      )}

      <ExportShell
        nudgeBannerProps={showExportSharePrompt ? {
          text: 'Master exported! Create a share card to flex your work?',
          actionLabel: 'Create Card',
          onAction: async () => {
            setShowExportSharePrompt(false);
            if (processedMetrics) {
              try {
                const options: GenerateEchoReportCardOptions = {
                  trackName: currentFileName || 'Mastered Track',
                  report: echoReport || undefined,
                  beforeMetrics: originalMetrics || undefined,
                  afterMetrics: processedMetrics,
                  lufs: processedMetrics.lufs?.integrated,
                  dynamicRange: processedMetrics.crestFactor,
                  verdict: echoReport?.verdict,
                  improvementPercent: originalMetrics && processedMetrics
                    ? Math.round(Math.abs((processedMetrics.lufs?.integrated || -14) - (originalMetrics.lufs?.integrated || -20)) * 10)
                    : undefined,
                  processedConfig: currentConfig,
                };
                const card = await generateEchoReportCard(options);
                setExportShareCard(card);
                setShowExportShareModal(true);
              } catch (err) {
                console.error('Failed to generate share card:', err);
              }
            }
          },
          onDismiss: () => setShowExportSharePrompt(false),
        } : null}
        shareableCardModalProps={showExportShareModal && exportShareCard ? {
          card: exportShareCard,
          onClose: () => {
            setShowExportShareModal(false);
            setExportShareCard(null);
          },
          nudgeText: 'Show off those stats!',
        } : null}
      />

      {/* Evidence Lab */}
      {showEvidenceLab && (
        <div className="fixed inset-0 z-[120] bg-black overflow-y-auto">
          <EvidenceDashboard onClose={() => setShowEvidenceLab(false)} />
        </div>
      )}

      {settingsPanel}

      {/* History Timeline */}
      {showHistoryTimeline && (
        <Suspense fallback={null}>
          <HistoryTimeline
            isOpen={showHistoryTimeline}
            onClose={() => setShowHistoryTimeline(false)}
            onJumpToEntry={handleJumpToHistoryEntry}
            onSetSnapshotA={handleSetSnapshotA}
            onSetSnapshotB={handleSetSnapshotB}
            snapshotAId={snapshotAId}
            snapshotBId={snapshotBId}
            snapshotALabel={snapshotALabel}
            snapshotBLabel={snapshotBLabel}
            snapshotABActive={snapshotABActive}
            onClearSnapshotAB={handleClearSnapshotAB}
          />
        </Suspense>
      )}

      <Suspense fallback={null}>
        <OrchestrationShell
          mergeModalProps={{
            isOpen: showMergeModal,
            branches: timelineBranches,
            defaultTargetBranchId: activeTimelineBranchId,
            isMerging: isTimelineDispatching,
            error: mergeError,
            onClose: () => {
              if (isTimelineDispatching) return;
              setShowMergeModal(false);
              setMergeError(null);
            },
            onMerge: handleTimelineMergeBranches,
          }}
          accModalProps={{
            isOpen: showAccModal,
            token: accToken,
            reason: accReason,
            onConfirm: handleAccConfirm,
            onDismiss: handleAccDismiss,
            isLoading: accIsLoading,
          }}
          proposalPanelProps={null /* Disabled per user request */}
        />
      </Suspense>

      {/* Notification System */}
      <NotificationManager
        notifications={notifications}
        onDismiss={dismissNotification}
      />

      {/* Demo Dashboard (Ghost System Modal) */}
      {showDemoMode && (
        <Suspense fallback={null}>
          <DemoDashboard onClose={() => setShowDemoMode(false)} />
        </Suspense>
      )}

      {/* Album Mode Phase 3 Wrapper */}
      <AnimatePresence>
        {albumFiles && (
          <Suspense fallback={null}>
            <AlbumModeRoute
              initialFiles={albumFiles}
              onExit={() => setAlbumFiles(null)}
            />
          </Suspense>
        )}
      </AnimatePresence>

      </div>
    </CapabilityProvider>
  );
};

export default App;
