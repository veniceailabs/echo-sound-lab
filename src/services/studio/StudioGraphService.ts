import { ESLStudio, StudioGraph, HardwareFingerprint, RoomFingerprint } from '../../types/eslStudio';
import { BUILT_IN_MICROPHONES, BUILT_IN_INTERFACES, BUILT_IN_HEADPHONES, BUILT_IN_ROOMS } from './studioGraphFingerprints';

export class StudioGraphService {
  private static instance: StudioGraphService;

  private constructor() {}

  static getInstance(): StudioGraphService {
    if (!StudioGraphService.instance) {
      StudioGraphService.instance = new StudioGraphService();
    }
    return StudioGraphService.instance;
  }

  /**
   * Matches a string (e.g., "AKG C214") against the fingerprint dictionary.
   * Simple string inclusion logic for v0.
   */
  private matchHardware(query: string, dictionary: HardwareFingerprint[]): HardwareFingerprint | undefined {
    if (!query || query.toLowerCase() === 'unknown') return undefined;
    const q = query.toLowerCase();
    
    for (const fp of dictionary) {
      if (q.includes(fp.displayName.toLowerCase())) {
        return { ...fp }; // return copy
      }
    }
    // Specific edge cases
    if (q.includes('c214')) return { ...dictionary.find(f => f.id === 'mic_akg_c214')! };
    if (q.includes('sm7b')) return { ...dictionary.find(f => f.id === 'mic_shure_sm7b')! };
    if (q.includes('u87')) return { ...dictionary.find(f => f.id === 'mic_neumann_u87')! };
    if (q.includes('scarlett') && q.includes('2i2')) return { ...dictionary.find(f => f.id === 'int_scarlett_2i2')! };
    if (q.includes('dt 990') || q.includes('dt990')) return { ...dictionary.find(f => f.id === 'hp_dt990_pro')! };

    return undefined;
  }

  private matchRoom(roomType: string): RoomFingerprint | undefined {
    const q = roomType.toLowerCase();
    if (q.includes('untreated')) return { ...BUILT_IN_ROOMS.find(r => r.id === 'room_untreated')! };
    if (q.includes('semi') && q.includes('treated')) return { ...BUILT_IN_ROOMS.find(r => r.id === 'room_semi_treated')! };
    if (q.includes('treated')) return { ...BUILT_IN_ROOMS.find(r => r.id === 'room_treated')! };
    return undefined;
  }

  public deriveGraph(studio: ESLStudio): StudioGraph {
    const fingerprints = {
      microphone: this.matchHardware(studio.hardware.microphone, BUILT_IN_MICROPHONES),
      audioInterface: this.matchHardware(studio.hardware.audioInterface, BUILT_IN_INTERFACES),
      headphones: this.matchHardware(studio.hardware.headphones, BUILT_IN_HEADPHONES),
      monitors: this.matchHardware(studio.hardware.monitors, BUILT_IN_HEADPHONES), // using headphones dict for now if needed
      room: this.matchRoom(studio.acoustics.roomType)
    };

    let recordingRiskScore = 0;
    let monitoringBiasScore = 0;
    let recommendedSetupMoves: string[] = [];
    let councilContextNotes: string[] = [];

    // Evaluate Microphones
    if (fingerprints.microphone) {
      if (fingerprints.microphone.id === 'mic_shure_sm7b') recordingRiskScore += 20; // Needs gain
      if (fingerprints.microphone.id === 'mic_akg_c214') recordingRiskScore += 10; // Harsh highs risk
      
      recommendedSetupMoves.push(...fingerprints.microphone.recommendedCompensation);
      councilContextNotes.push(`Microphone (${fingerprints.microphone.displayName}): ${fingerprints.microphone.frequencyBias}`);
    }

    // Evaluate Room
    if (fingerprints.room) {
      if (fingerprints.room.reflectionRisk === 'high') recordingRiskScore += 40;
      if (fingerprints.room.reflectionRisk === 'medium') recordingRiskScore += 20;

      recommendedSetupMoves.push(...fingerprints.room.recommendedSetupMoves);
      councilContextNotes.push(`Room (${fingerprints.room.displayName}): Reflection risk is ${fingerprints.room.reflectionRisk}.`);
    }

    // Evaluate Interface
    if (fingerprints.audioInterface) {
      councilContextNotes.push(`Interface (${fingerprints.audioInterface.displayName}): ${fingerprints.audioInterface.frequencyBias}`);
    }

    // Evaluate Headphones
    if (fingerprints.headphones) {
      if (fingerprints.headphones.id === 'hp_dt990_pro') monitoringBiasScore += 30; // Bright
      councilContextNotes.push(`Monitoring (${fingerprints.headphones.displayName}): ${fingerprints.headphones.frequencyBias}`);
    }

    // Interactive risks
    if (fingerprints.microphone?.id === 'mic_akg_c214' && fingerprints.room?.reflectionRisk === 'high') {
      recordingRiskScore += 15;
      councilContextNotes.push('SYNERGY RISK: Wide cardioid C214 in untreated room will capture heavy phase/comb filtering.');
    }

    if (fingerprints.microphone?.id === 'mic_shure_sm7b' && fingerprints.audioInterface?.id === 'int_scarlett_2i2') {
      councilContextNotes.push('SYNERGY RISK: SM7B requires massive gain; Scarlett preamps may introduce noise at maximum gain.');
    }

    // Evaluate Acoustic Digital Twin
    const twin = studio.studioGraph?.twin || studio.visionProvider?.provider === 'ollama' ? studio.studioGraph?.twin : undefined; // Fallback to preserved twin if exists, else it should be passed in but we don't have it directly. Actually, the twin is stored on `studio.studioGraph?.twin`. Wait, if we are recalculating `studioGraph` from `studio`, we should preserve `studio.studioGraph?.twin`.
    
    // We need to fetch the twin from the incoming studio object before we overwrite it.
    const incomingTwin = studio.studioGraph?.twin;

    if (incomingTwin) {
      if (incomingTwin.monitorAsymmetryInches && incomingTwin.monitorAsymmetryInches > 6) {
        recommendedSetupMoves.push(`Move one monitor ${incomingTwin.monitorAsymmetryInches} inches to balance the stereo image.`);
      }
      if (incomingTwin.leftMonitorWallDistanceInches && incomingTwin.leftMonitorWallDistanceInches < 12) {
        recommendedSetupMoves.push('Pull monitors away from the wall to reduce boundary interference.');
      }
      if (incomingTwin.deskReflectionProximity === 'close') {
        recommendedSetupMoves.push('Angle the microphone slightly up or place a blanket on the desk to kill the first reflection.');
        recordingRiskScore += 15;
      }
      if (incomingTwin.microphoneOffAxisAngle && incomingTwin.microphoneOffAxisAngle > 15) {
        recommendedSetupMoves.push(`Rotate the microphone ${incomingTwin.microphoneOffAxisAngle}° to be directly on-axis with the source.`);
      }
      if (incomingTwin.microphoneProximityInches && incomingTwin.microphoneProximityInches > 12 && fingerprints.room?.reflectionRisk === 'high') {
         recommendedSetupMoves.push(`Move microphone closer (currently ~${incomingTwin.microphoneProximityInches} inches) to increase direct-to-reverberant ratio in this untreated room.`);
      }
    }

    // Deduplicate moves
    recommendedSetupMoves = Array.from(new Set(recommendedSetupMoves));

    return {
      fingerprints,
      twin: incomingTwin,
      recordingRiskScore: Math.min(100, recordingRiskScore),
      monitoringBiasScore: Math.min(100, monitoringBiasScore),
      recommendedSetupMoves,
      councilContextNotes
    };
  }
}

export const studioGraphService = StudioGraphService.getInstance();
