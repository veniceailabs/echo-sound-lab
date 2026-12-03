import { ESLProject, TimelineRegion } from '../../types';
import { AgentContext, EslAgent, AIApprovalProposal } from '../../types/eslAgents';
import { DesktopProjectService } from '../desktopProjectService';
import { globalStudioService } from '../studio/GlobalStudioService';

export interface RegionAnalysisReport {
  regionId: string;
  timestamp: string;
  verdict: 'clean' | 'warning' | 'fail';
  consensusSummary: string;
  metrics: {
    peakDb: number;
    rmsDb: number;
    noiseFloorDb: number;
  };
  recommendations: string[];
}

export class RegionAnalysisService implements EslAgent {
  public name = 'Engineering Council';
  public role = 'technical_standards_and_physics';

  private static instance: RegionAnalysisService;

  private constructor() {}

  static getInstance(): RegionAnalysisService {
    if (!RegionAnalysisService.instance) {
      RegionAnalysisService.instance = new RegionAnalysisService();
    }
    return RegionAnalysisService.instance;
  }

  async analyzeRegion(project: ESLProject, region: TimelineRegion): Promise<RegionAnalysisReport> {
    console.log(`[RegionAnalysisService] Initiating analysis for region ${region.id}`);

    // Mock extracting lightweight fingerprint / analyzing audio
    // In v0 we just simulate a delay for the Engineering Council to run.
    await new Promise(resolve => setTimeout(resolve, 1500));

    // For now, let's just make a mock determination based on the region name or random
    const verdict = region.name.toLowerCase().includes('bad') ? 'warning' : 'clean';
    // Contextualize with Intent Engine (Creative Contract) & Studio Profile
    const contract = project.metadata.contract;
    const studio = globalStudioService.getActiveStudio();

    let baseSummary = verdict === 'clean' 
      ? "Engineering Council Consensus: Audio meets broadcast standards. Dynamics are stable and noise floor is acceptable."
      : "Engineering Council Consensus: Detected potential plosives or excessive noise floor. Recommend reviewing the source recording.";
    
    let recommendations = verdict === 'clean' 
      ? ["Ready for processing.", "No destructive action required."]
      : ["Consider a high-pass filter.", "Check for plosives."];

    if (studio.studioGraph) {
      const graph = studio.studioGraph;
      
      // Inject physical context into base summary
      if (graph.councilContextNotes.length > 0) {
        baseSummary += `\n[Studio Graph Physics Context]: ${graph.councilContextNotes.join(' | ')}`;
      }

      // Inject specific heuristics
      if (graph.fingerprints.headphones?.id === 'hp_dt990_pro') {
        recommendations.push("MONITORING WARNING: DT 990 Pro has a significant 8-10kHz peak. Be cautious not to over-de-ess vocals simply because they sound harsh in these headphones.");
      }

      if (graph.fingerprints.microphone?.id === 'mic_akg_c214' && graph.fingerprints.room?.reflectionRisk !== 'low') {
        recommendations.push("RECORDING WARNING: AKG C214 wide cardioid pattern in this room likely captured heavy comb filtering. Apply aggressive de-reverb or dynamic EQ to 4-5kHz.");
      }

      if (graph.fingerprints.audioInterface?.id === 'int_scarlett_2i2') {
        recommendations.push("HARDWARE NOTE: Verify Scarlett 2i2 didn't clip the converter on peaks. Headroom may be limited if tracked hot.");
      }

      if (graph.fingerprints.room?.reflectionRisk === 'high' || graph.fingerprints.room?.id === 'room_untreated') {
        recommendations.push("ACOUSTIC RISK: High reflection risk detected. Listen carefully for flutter echo and low-end buildup before committing EQ.");
      }

      // Inject Digital Twin spatial geometry
      if (graph.twin) {
        if (graph.twin.deskReflectionProximity === 'close') {
          recommendations.push(`DIGITAL TWIN: Comb filtering detected. Your Studio Graph shows your mic is very close to a desk reflection point. Moving the mic forward or angling it up may fix this without needing a plugin.`);
        }
        if (graph.twin.microphoneProximityInches && graph.twin.microphoneProximityInches > 12 && graph.fingerprints.room?.reflectionRisk !== 'low') {
          recommendations.push(`DIGITAL TWIN: You are tracking ~${graph.twin.microphoneProximityInches} inches from the mic in an untreated room. Consider moving to within 6 inches to increase direct signal and naturally reduce room reverb.`);
        }
        if (graph.twin.standingWaveRisk === 'high') {
          recommendations.push(`DIGITAL TWIN: High standing wave risk detected in your geometry. Low-end may translate poorly. Cross-reference mixes on car speakers or headphones.`);
        }
      }
    } else if (studio.acoustics.roomType === 'untreated' || studio.acoustics.description.toLowerCase().includes('reflection risk')) {
      if (verdict === 'warning') {
        baseSummary += ` (Note: Recorded in ${studio.acoustics.roomType} environment with ${studio.hardware.microphone})`;
        recommendations.push("Apply de-reverb to compensate for untreated room reflections / comb filtering.");
      }
    }

    if (contract) {
      if (verdict === 'warning') {
        const wantsDistortion = contract.nonNegotiables.some(n => n.toLowerCase().includes('saturation') || n.toLowerCase().includes('distortion') || n.toLowerCase().includes('clipping'));
        if (wantsDistortion) {
          baseSummary = "Engineering Council Consensus: Detected heavy noise/distortion. Normally this is a warning, but it aligns with your non-negotiable intent to retain saturation.";
          recommendations = ["Retain saturation as per intent.", "Proceed to creative mix."];
        }
      }
    }
    
    const report: RegionAnalysisReport = {
      regionId: region.id,
      timestamp: new Date().toISOString(),
      verdict,
      consensusSummary: baseSummary,
      metrics: {
        peakDb: -3.2,
        rmsDb: -14.5,
        noiseFloorDb: verdict === 'clean' ? -70 : -45
      },
      recommendations
    };

    // Save report to .esl
    await DesktopProjectService.createProjectFolder('Analysis/regions');
    const filename = `Analysis/regions/${region.id}.json`;
    await DesktopProjectService.writeProjectFile(filename, JSON.stringify(report, null, 2));

    // Update project state with the pointer
    const state = DesktopProjectService.getProjectState();
    if (state) {
      for (const track of state.tracks) {
        for (const lane of track.lanes) {
          const r = lane.regions.find(reg => reg.id === region.id);
          if (r) {
            r.analysisStatus = report.verdict;
            r.latestAnalysisPath = filename;
          }
        }
      }
      await DesktopProjectService.updateProjectState(state);
    }

    return report;
    return report;
  }

  // Implementation of EslAgent for Orchestrator runs
  async analyze(context: AgentContext): Promise<AIApprovalProposal[]> {
    const { project } = context;
    const proposals: AIApprovalProposal[] = [];
    
    for (const track of project.tracks) {
      for (const lane of track.lanes) {
        for (const region of lane.regions) {
          // If unanalyzed or we want to re-analyze, run the heuristic
          if (region.name.toLowerCase().includes('bad') || region.analysisStatus === 'warning') {
            const report = await this.analyzeRegion(project, region);
            if (report.verdict !== 'clean') {
               report.recommendations.forEach(rec => {
                  proposals.push({
                     id: `eng_${region.id}_${Date.now()}`,
                     source: this.name,
                     type: 'edit_region',
                     timestamp: new Date().toISOString(),
                     confidence: 0.8,
                     priority: 'high',
                     description: `[${region.name}] ${rec}`
                  });
               });
            }
          }
        }
      }
    }
    
    return proposals;
  }
}

export const regionAnalysisService = RegionAnalysisService.getInstance();
