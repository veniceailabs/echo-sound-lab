import { desktopAPI, isDesktop } from '../../utils/electronDesktopApi';
import { DesktopProjectService } from '../desktopProjectService';
import { SessionTrack, TimelineRegion, AudioClip } from '../../types';
import { v4 as uuidv4 } from 'uuid';

export interface AudioDeviceInfo {
  deviceId: string;
  groupId: string;
  kind: MediaDeviceKind;
  label: string;
}

class DesktopAudioDeviceService {
  /**
   * Request microphone permission from the OS.
   * If in desktop mode, it calls the native dialog.
   * Then it uses getUserMedia to ensure labels are unlocked.
   */
  async requestPermission(): Promise<boolean> {
    try {
      if (isDesktop) {
        const granted = await desktopAPI.requestMicrophoneAccess();
        if (!granted) return false;
      }

      // We still need to trigger getUserMedia to unlock the device labels in Chromium
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Stop tracks immediately to avoid keeping the mic hot
      stream.getTracks().forEach(track => track.stop());
      return true;
    } catch (err) {
      console.warn('Microphone access denied or error:', err);
      return false;
    }
  }

  /**
   * Enumerate all audio input and output devices
   */
  async enumerateDevices(): Promise<{ inputs: AudioDeviceInfo[]; outputs: AudioDeviceInfo[] }> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(d => d.kind === 'audioinput').map(this.mapDeviceInfo);
      const outputs = devices.filter(d => d.kind === 'audiooutput').map(this.mapDeviceInfo);
      return { inputs, outputs };
    } catch (err) {
      console.error('Failed to enumerate devices:', err);
      return { inputs: [], outputs: [] };
    }
  }

  /**
   * Records a short test take using the specified input device.
   * Returns a Blob after ~3 seconds or when stopped.
   */
  async recordTestTake(deviceId: string, durationMs: number = 3000): Promise<Blob | null> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: deviceId } }
      });
      
      return new Promise((resolve) => {
        const mediaRecorder = new MediaRecorder(stream);
        const chunks: Blob[] = [];

        mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };

        mediaRecorder.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
          const blob = new Blob(chunks, { type: 'audio/webm' });
          resolve(blob);
        };

        mediaRecorder.start();

        // Auto-stop after duration
        setTimeout(() => {
          if (mediaRecorder.state === 'recording') {
            mediaRecorder.stop();
          }
        }, durationMs);
      });
    } catch (err) {
      console.error('Failed to record test take:', err);
      return null;
    }
  }

  /**
   * Saves the recorded Blob to the active project's Audio/Recorded/ folder,
   * then updates the project.esl.json timeline state.
   */
  async saveTestTake(blob: Blob): Promise<string | null> {
    if (!isDesktop) {
      console.log('Not in desktop mode. Skipping native save.');
      return null;
    }

    try {
      const arrayBuffer = await blob.arrayBuffer();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const trackName = 'Vocal 1';
      const filename = `take-${trackName.replace(/\\s+/g, '')}-${timestamp}.webm`;
      
      const success = await DesktopProjectService.writeProjectFile(`Audio/Recorded/${filename}`, arrayBuffer);
      if (!success) return null;

      // Update Timeline state
      const state = DesktopProjectService.getProjectState();
      if (state) {
        let track = state.tracks.find(t => t.name === trackName);
        if (!track) {
          track = {
            id: uuidv4(),
            name: trackName,
            type: 'audio',
            lanes: [{
              id: uuidv4(),
              name: 'Take 1',
              regions: [],
              muted: false,
              soloed: false
            }],
            automation: [],
            plugins: [],
            volumeDb: 0,
            pan: 0,
            muted: false,
            soloed: false,
            sends: []
          };
          state.tracks.push(track);
        }

        const clip: AudioClip = {
          id: uuidv4(),
          name: `Take ${timestamp}`,
          startSample: 0, // In a real timeline this would be based on playhead
          durationSamples: 44100 * 3, // ~3 seconds approx
          sourceFilePath: `Audio/Recorded/${filename}`,
          offsetSamples: 0,
          gainDb: 0,
          muted: false
        };

        const region: TimelineRegion = {
          id: uuidv4(),
          name: `Region ${timestamp}`,
          startSample: 0,
          durationSamples: clip.durationSamples,
          clips: [clip],
          muted: false,
          locked: false
        };

        if (track.lanes.length === 0) {
          track.lanes.push({ id: uuidv4(), name: 'Take 1', regions: [], muted: false, soloed: false });
        }
        track.lanes[0].regions.push(region);

        await DesktopProjectService.updateProjectState(state);
      }

      return filename;
    } catch (err) {
      console.error('Failed to save test take:', err);
      return null;
    }
  }

  private mapDeviceInfo(d: MediaDeviceInfo): AudioDeviceInfo {
    return {
      deviceId: d.deviceId,
      groupId: d.groupId,
      kind: d.kind,
      label: d.label || 'Unknown Device (Permission Required)'
    };
  }
}

export const desktopAudioDeviceService = new DesktopAudioDeviceService();
