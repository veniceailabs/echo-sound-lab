import { HardwareProfile, AcousticProfile, VisionProviderConfig } from '../../types';
import { DEFAULT_VISION_PROVIDER_CONFIG } from '../../types/eslStudio';

export interface StudioCalibrationDraft {
  detectedHardware: HardwareProfile;
  detectedAcoustics: AcousticProfile;
  confidenceScore: number;
  placementNotes: string;
  recommendedMoves: string[];
  warnings?: string[];
  twin?: {
    microphoneProximityInches?: number;
    microphoneOffAxisAngle?: number;
    leftMonitorWallDistanceInches?: number;
    rightMonitorWallDistanceInches?: number;
    monitorAsymmetryInches?: number;
    deskReflectionProximity?: 'close' | 'moderate' | 'far' | 'none';
    standingWaveRisk: 'low' | 'medium' | 'high';
  };
  provider: 'ollama' | 'nexus' | 'fallback';
}

export interface ProviderStatus {
  reachable: boolean;
  provider: 'ollama' | 'nexus' | 'fallback';
  modelAvailable: boolean;
  modelName?: string;
  error?: string;
}

interface LLMJsonResponse {
  microphone: string;
  audioInterface: string;
  headphonesOrMonitors: string;
  roomType: 'treated' | 'semi_treated' | 'untreated' | 'unknown';
  reflectionRisk: 'low' | 'medium' | 'high';
  placementNotes: string[];
  recommendedMoves: string[];
  confidence: number;
  warnings: string[];
  twin?: {
    microphoneProximityInches?: number;
    microphoneOffAxisAngle?: number;
    leftMonitorWallDistanceInches?: number;
    rightMonitorWallDistanceInches?: number;
    monitorAsymmetryInches?: number;
    deskReflectionProximity?: 'close' | 'moderate' | 'far' | 'none';
    standingWaveRisk: 'low' | 'medium' | 'high';
  };
}

// Used for QA / unit-testing the pipeline
export interface VisionQAResult {
  testName: string;
  passed: boolean;
  detail: string;
}

export class StudioVisionCalibrationService {
  private static instance: StudioVisionCalibrationService;
  private providerConfig: VisionProviderConfig = { ...DEFAULT_VISION_PROVIDER_CONFIG };

  private constructor() {}

  static getInstance(): StudioVisionCalibrationService {
    if (!StudioVisionCalibrationService.instance) {
      StudioVisionCalibrationService.instance = new StudioVisionCalibrationService();
    }
    return StudioVisionCalibrationService.instance;
  }

  setProviderConfig(config: VisionProviderConfig) {
    this.providerConfig = config;
  }

  getProviderConfig(): VisionProviderConfig {
    return { ...this.providerConfig };
  }

  /** Probes the endpoint without needing an image. Returns model availability status. */
  async testProviderConnection(): Promise<ProviderStatus> {
    const endpoint = this.providerConfig.provider === 'ollama'
      ? `${this.providerConfig.ollamaEndpoint}/api/tags`
      : `${this.providerConfig.nexusEndpoint}/health`;

    try {
      const res = await fetch(endpoint, { method: 'GET', signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      if (this.providerConfig.provider === 'ollama') {
        const data = await res.json();
        const models: string[] = (data.models || []).map((m: any) => m.name as string);
        const modelAvailable = models.some(m => m.startsWith(this.providerConfig.ollamaModel));
        return {
          reachable: true,
          provider: 'ollama',
          modelAvailable,
          modelName: this.providerConfig.ollamaModel,
          error: modelAvailable ? undefined : `Model "${this.providerConfig.ollamaModel}" not found. Available: ${models.join(', ') || 'none'}`
        };
      }

      return { reachable: true, provider: 'nexus', modelAvailable: true, modelName: 'nexus-vision' };

    } catch (err: any) {
      return {
        reachable: false,
        provider: this.providerConfig.provider,
        modelAvailable: false,
        error: `Connection failed: ${err.message}`
      };
    }
  }

  async analyzeStudioImage(base64Images: string[], hints?: string): Promise<StudioCalibrationDraft> {
    console.log(`[StudioVisionCalibrationService] Analyzing via ${this.providerConfig.provider}...`);

    const base64Data = base64Images.map(img => img.split(',')[1] || img);

    const systemPrompt = `You are an expert acoustic engineer analyzing a studio setup based on multiple images (e.g. Front, Left, Right).
Analyze the provided images of a recording studio or setup.
Reconstruct the physical dimensions (Acoustic Digital Twin). Estimate distances in inches.
Respond ONLY with valid JSON matching this exact schema, no markdown, no extra text:
{
  "microphone": "detected microphone model or Unknown",
  "audioInterface": "detected interface or Unknown",
  "headphonesOrMonitors": "detected monitors/headphones or Unknown",
  "roomType": "treated" | "semi_treated" | "untreated" | "unknown",
  "reflectionRisk": "low" | "medium" | "high",
  "placementNotes": ["array of placement observations"],
  "recommendedMoves": ["array of actionable improvements"],
  "confidence": 0.0,
  "warnings": ["array of critical acoustic warnings"],
  "twin": {
    "microphoneProximityInches": 0,
    "microphoneOffAxisAngle": 0,
    "leftMonitorWallDistanceInches": 0,
    "rightMonitorWallDistanceInches": 0,
    "monitorAsymmetryInches": 0,
    "deskReflectionProximity": "close" | "moderate" | "far" | "none",
    "standingWaveRisk": "low" | "medium" | "high"
  }
}
User hints: ${hints || 'None'}`;

    const endpoint = this.providerConfig.provider === 'nexus' && this.providerConfig.nexusEndpoint
      ? `${this.providerConfig.nexusEndpoint}/api/generate`
      : `${this.providerConfig.ollamaEndpoint}/api/generate`;

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          model: this.providerConfig.ollamaModel,
          prompt: systemPrompt,
          images: base64Data,
          stream: false,
          format: 'json'
        })
      });

      if (!response.ok) throw new Error(`Vision API error: ${response.status}`);

      const result = await response.json();
      const parsed = this.parseModelOutput(result.response);

      return {
        detectedHardware: {
          audioInterface: parsed.audioInterface,
          microphone: parsed.microphone,
          headphones: parsed.headphonesOrMonitors,
          monitors: parsed.headphonesOrMonitors,
        },
        detectedAcoustics: {
          roomType: (parsed.roomType === 'treated' || parsed.roomType === 'untreated') ? parsed.roomType : 'untreated',
          noiseFloorDb: parsed.roomType === 'untreated' ? -45 : -65,
          description: `Reflection Risk: ${parsed.reflectionRisk}. ` + (parsed.warnings.length > 0 ? parsed.warnings.join(' ') : '')
        },
        confidenceScore: parsed.confidence,
        placementNotes: parsed.placementNotes.join(' '),
        recommendedMoves: parsed.recommendedMoves,
        warnings: parsed.warnings,
        twin: parsed.twin,
        provider: this.providerConfig.provider === 'nexus' ? 'nexus' : 'ollama'
      };

    } catch (error) {
      console.error('[StudioVisionCalibrationService] Provider failed, using fallback:', error);
      return this.getMockFallback();
    }
  }

  private parseModelOutput(raw: string): LLMJsonResponse {
    let cleaned = raw.trim();
    // Strip markdown fences
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    return JSON.parse(cleaned);
  }

  private getMockFallback(): StudioCalibrationDraft {
    return {
      detectedHardware: {
        audioInterface: 'Focusrite Scarlett (Fallback)',
        microphone: 'Audio-Technica AT2020 (Fallback)',
        headphones: 'DT990 Pro',
        monitors: 'None detected',
      },
      detectedAcoustics: {
        roomType: 'untreated',
        noiseFloorDb: -45,
        description: 'Reflection Risk: high. Corner desk setup, hard surfaces visible.'
      },
      confidenceScore: 0.85,
      placementNotes: 'Microphone is positioned close to a reflective corner wall, which will cause early reflections and comb filtering.',
      recommendedMoves: [
        'Move the microphone 2 feet away from the corner wall.',
        'Place a heavy blanket or acoustic panel behind the microphone.',
        'Expect to use de-reverb during mixdown if recording in this position.'
      ],
      warnings: ['High reflection risk detected near corner.'],
      twin: {
        microphoneProximityInches: 18,
        microphoneOffAxisAngle: 0,
        deskReflectionProximity: 'close',
        standingWaveRisk: 'high',
        leftMonitorWallDistanceInches: 6,
        rightMonitorWallDistanceInches: 6,
        monitorAsymmetryInches: 0
      },
      provider: 'fallback'
    };
  }

  /** Run all QA tests. Returns a report of pass/fail. */
  async runQA(): Promise<VisionQAResult[]> {
    const results: VisionQAResult[] = [];

    // Test 1: fallback when provider unavailable
    try {
      const savedConfig = this.getProviderConfig();
      this.setProviderConfig({ ...savedConfig, ollamaEndpoint: 'http://localhost:19999' }); // unreachable
      // analyzeStudioImage takes an array of images.
      const draft = await this.analyzeStudioImage(['data:image/png;base64,iVBORw0KGgo=']);
      results.push({ testName: 'FALLBACK when provider unavailable', passed: draft.provider === 'fallback', detail: `provider=${draft.provider}` });
      this.setProviderConfig(savedConfig);
    } catch (e: any) {
      results.push({ testName: 'FALLBACK when provider unavailable', passed: false, detail: e.message });
    }

    // Test 2: malformed JSON is handled safely
    try {
      const parsed = (() => {
        try { this['parseModelOutput']('NOT JSON AT ALL'); return null; } catch { return 'caught'; }
      })();
      results.push({ testName: 'Malformed JSON handled safely', passed: parsed === 'caught', detail: 'Exception thrown and caught safely' });
    } catch {
      results.push({ testName: 'Malformed JSON handled safely', passed: false, detail: 'Unexpected failure' });
    }

    // Test 3: valid JSON parses correctly
    try {
      const validJson: LLMJsonResponse = {
        microphone: 'AKG C214', audioInterface: 'Scarlett 2i2', headphonesOrMonitors: 'DT990 Pro',
        roomType: 'untreated', reflectionRisk: 'high',
        placementNotes: ['Too close to wall'], recommendedMoves: ['Move back 2ft'],
        confidence: 0.92, warnings: ['Corner reflection']
      };
      const parsed = this['parseModelOutput'](JSON.stringify(validJson));
      const ok = parsed.microphone === 'AKG C214' && parsed.confidence === 0.92;
      results.push({ testName: 'Valid JSON parses into StudioCalibrationDraft', passed: ok, detail: `mic=${parsed.microphone}, confidence=${parsed.confidence}` });
    } catch (e: any) {
      results.push({ testName: 'Valid JSON parses into StudioCalibrationDraft', passed: false, detail: e.message });
    }

    // Test 4: confidence and warnings render
    const draft = this.getMockFallback();
    results.push({ testName: 'Confidence renders', passed: typeof draft.confidenceScore === 'number', detail: `confidence=${draft.confidenceScore}` });
    results.push({ testName: 'Warnings render', passed: Array.isArray(draft.warnings) && (draft.warnings?.length ?? 0) > 0, detail: `warnings=${draft.warnings?.join(', ')}` });

    // Test 5: provider connection test returns structured status
    const status = await this.testProviderConnection();
    results.push({ testName: 'Test Provider returns structured status', passed: typeof status.reachable === 'boolean', detail: `reachable=${status.reachable}, model=${status.modelAvailable}` });

    return results;
  }
}

export const studioVisionCalibrationService = StudioVisionCalibrationService.getInstance();
