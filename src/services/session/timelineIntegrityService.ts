import { ESLProject, SessionTrack, TimelineRegion, AudioClip } from '../../types';
import { DesktopProjectService } from '../desktopProjectService';

export interface TimelineIntegrityReport {
  timestamp: string;
  projectId: string;
  totalRegionsChecked: number;
  totalClipsChecked: number;
  errors: IntegrityError[];
  warnings: IntegrityWarning[];
  pass: boolean;
}

export interface IntegrityError {
  type: 'negative_start' | 'zero_duration' | 'negative_offset' | 'invalid_fade' | 'missing_file' | 'orphan_clip';
  regionId?: string;
  clipId?: string;
  message: string;
}

export interface IntegrityWarning {
  type: string;
  regionId?: string;
  message: string;
}

export class TimelineIntegrityService {
  private static instance: TimelineIntegrityService;

  private constructor() {}

  static getInstance(): TimelineIntegrityService {
    if (!TimelineIntegrityService.instance) {
      TimelineIntegrityService.instance = new TimelineIntegrityService();
    }
    return TimelineIntegrityService.instance;
  }

  async validateTimeline(project: ESLProject): Promise<TimelineIntegrityReport> {
    const report: TimelineIntegrityReport = {
      timestamp: new Date().toISOString(),
      projectId: project.metadata.songName || 'unknown',
      totalRegionsChecked: 0,
      totalClipsChecked: 0,
      errors: [],
      warnings: [],
      pass: true
    };

    // Keep track of valid clips to check for orphans if we had a flat clip pool (for now clips are nested in regions)
    // Since clips are nested, structural orphans don't happen unless a clip has no region, which isn't possible in our schema.
    // We'll define an orphan clip as a clip with 0 volume or muted but still consuming resources (as a warning).

    for (const track of project.tracks) {
      for (const lane of track.lanes) {
        for (const region of lane.regions) {
          report.totalRegionsChecked++;

          // Check region math
          if (region.startSample < 0) {
            report.errors.push({ type: 'negative_start', regionId: region.id, message: `Region ${region.id} has negative startSample: ${region.startSample}` });
          }
          if (region.durationSamples <= 0) {
            report.errors.push({ type: 'zero_duration', regionId: region.id, message: `Region ${region.id} has zero or negative duration: ${region.durationSamples}` });
          }

          for (const clip of region.clips) {
            report.totalClipsChecked++;

            if (clip.offsetSamples < 0) {
              report.errors.push({ type: 'negative_offset', regionId: region.id, clipId: clip.id, message: `Clip ${clip.id} has negative offset: ${clip.offsetSamples}` });
            }
            if (clip.durationSamples <= 0) {
              report.errors.push({ type: 'zero_duration', regionId: region.id, clipId: clip.id, message: `Clip ${clip.id} has zero or negative duration` });
            }

            const fadeIn = clip.fadeInSamples || 0;
            const fadeOut = clip.fadeOutSamples || 0;
            if (fadeIn + fadeOut > clip.durationSamples) {
              report.errors.push({ type: 'invalid_fade', regionId: region.id, clipId: clip.id, message: `Clip ${clip.id} fades (${fadeIn} + ${fadeOut}) exceed duration (${clip.durationSamples})` });
            }

            // Check file existence
            const buffer = await DesktopProjectService.readProjectFileBuffer(clip.sourceFilePath);
            if (!buffer) {
              report.errors.push({ type: 'missing_file', regionId: region.id, clipId: clip.id, message: `Audio file missing: ${clip.sourceFilePath}` });
            }
            
            if (clip.muted || clip.gainDb <= -100) {
              report.warnings.push({ type: 'silent_clip', regionId: region.id, message: `Clip ${clip.id} is completely silent/muted.` });
            }
          }
        }
      }
    }

    report.pass = report.errors.length === 0;
    return report;
  }

  async generateReport(project: ESLProject): Promise<TimelineIntegrityReport> {
    const report = await this.validateTimeline(project);
    
    // Ensure reports folder exists
    await DesktopProjectService.createProjectFolder('reports');

    const filename = `reports/timeline-integrity-${report.timestamp.replace(/[:.]/g, '-')}.json`;
    await DesktopProjectService.writeProjectFile(filename, JSON.stringify(report, null, 2));

    return report;
  }
}

export const timelineIntegrityService = TimelineIntegrityService.getInstance();
