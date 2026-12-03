import { desktopAPI, isDesktop } from '../../utils/electronDesktopApi';
import { DesktopProjectService } from '../desktopProjectService';
import { desktopAudioDeviceService, AudioDeviceInfo } from './desktopAudioDeviceService';

export interface NativeAudioVerificationReport {
  timestamp: string;
  isDesktop: boolean;
  electronApiActive: boolean;
  permissionGranted: boolean;
  selectedInputDevice: AudioDeviceInfo | null;
  selectedOutputDevice: AudioDeviceInfo | null;
  sampleRate: number | null;
  channelCount: number | null;
  testTakeFilePath: string | null;
  recordingDurationMs: number;
  peakLevelDb: number;
  pass: boolean;
}

class NativeAudioVerificationService {
  /**
   * Generates and saves the verification report.
   */
  async generateReport(report: NativeAudioVerificationReport): Promise<boolean> {
    if (!isDesktop) return false;

    // Ensure reports folder exists
    await DesktopProjectService.createProjectFolder('reports');

    const filename = `reports/native-audio-verification-${report.timestamp.replace(/[:.]/g, '-')}.json`;
    return await DesktopProjectService.writeProjectFile(filename, JSON.stringify(report, null, 2));
  }
}

export const nativeAudioVerificationService = new NativeAudioVerificationService();
