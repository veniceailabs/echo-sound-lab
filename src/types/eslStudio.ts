export interface HardwareProfile {
  audioInterface: string;
  microphone: string;
  headphones: string;
  monitors: string;
}

export interface AcousticProfile {
  roomType: 'untreated' | 'treated' | 'professional' | 'mobile';
  noiseFloorDb: number;
  description: string;
}

export interface VisionProviderConfig {
  provider: 'ollama' | 'nexus';
  ollamaEndpoint: string;
  ollamaModel: string;
  nexusEndpoint?: string;
}

export const DEFAULT_VISION_PROVIDER_CONFIG: VisionProviderConfig = {
  provider: 'ollama',
  ollamaEndpoint: 'http://localhost:11434',
  ollamaModel: 'llava',
};

export type FingerprintSource = 'built_in' | 'user_calibrated' | 'vision_inferred';

export interface HardwareFingerprint {
  id: string;
  category: 'microphone' | 'interface' | 'headphones' | 'monitors';
  displayName: string;
  frequencyBias: string;
  noiseProfile: string;
  knownIssues: string[];
  recommendedCompensation: string[];
  confidence: number;
  source: FingerprintSource;
  isHeuristic: boolean; // Flag to indicate it's an engineering heuristic
}

export interface RoomFingerprint {
  id: string;
  displayName: string;
  reflectionRisk: 'low' | 'medium' | 'high';
  knownIssues: string[];
  recommendedSetupMoves: string[];
  confidence: number;
  source: FingerprintSource;
  isHeuristic: boolean;
}

export interface AcousticDigitalTwin {
  microphoneProximityInches?: number;
  microphoneOffAxisAngle?: number; // degrees
  leftMonitorWallDistanceInches?: number;
  rightMonitorWallDistanceInches?: number;
  monitorAsymmetryInches?: number;
  deskReflectionProximity?: 'close' | 'moderate' | 'far' | 'none';
  standingWaveRisk: 'low' | 'medium' | 'high';
}

export interface StudioGraph {
  fingerprints: {
    microphone?: HardwareFingerprint;
    audioInterface?: HardwareFingerprint;
    headphones?: HardwareFingerprint;
    monitors?: HardwareFingerprint;
    room?: RoomFingerprint;
  };
  twin?: AcousticDigitalTwin;
  recordingRiskScore: number; // 0-100 (higher = more risk)
  monitoringBiasScore: number; // 0-100 (higher = more bias/less flat)
  recommendedSetupMoves: string[];
  councilContextNotes: string[];
}


export interface ESLStudio {
  version: string;
  id: string;
  name: string;
  hardware: HardwareProfile;
  acoustics: AcousticProfile;
  defaultVocalChain: string[];
  visionProvider?: VisionProviderConfig;
  studioGraph?: StudioGraph; // Behavioral physics graph
  createdAt: string;
  updatedAt: string;
}
