import { DesktopProjectService } from '../desktopProjectService';
import { TimelineRegion } from '../../types';
import { globalEventBus } from '../EventBus';

export class TimelinePlaybackService {
  private static instance: TimelinePlaybackService;
  private audioContext: AudioContext;
  private activeSources: AudioBufferSourceNode[] = [];
  public isPlaying: boolean = false;
  private startTimeOffset: number = 0;
  private decodedBuffers: Map<string, AudioBuffer> = new Map();

  private constructor() {
    this.audioContext = new AudioContext();
    
    // Simple playhead animation loop
    setInterval(() => {
      if (this.isPlaying) {
        globalEventBus.emit('playback:timeUpdate', {
          currentTime: this.audioContext.currentTime - this.startTimeOffset
        });
      }
    }, 50);
  }

  static getInstance(): TimelinePlaybackService {
    if (!TimelinePlaybackService.instance) {
      TimelinePlaybackService.instance = new TimelinePlaybackService();
    }
    return TimelinePlaybackService.instance;
  }

  /**
   * Loads the current timeline from project.esl.json and decodes all referenced audio clips.
   */
  async loadTimeline(): Promise<void> {
    const state = DesktopProjectService.getProjectState();
    if (!state) return;

    for (const track of state.tracks) {
      if (track.type !== 'audio' || track.lanes.length === 0) continue;
      
      const activeLane = track.lanes[0];
      for (const region of activeLane.regions) {
        for (const clip of region.clips) {
          await this.decodeClip(clip.sourceFilePath);
        }
      }
    }
  }

  private async decodeClip(sourceFilePath: string): Promise<void> {
    if (this.decodedBuffers.has(sourceFilePath)) return;

    try {
      const arrayBuffer = await DesktopProjectService.readProjectFileBuffer(sourceFilePath);
      if (!arrayBuffer) {
        console.warn(`[TimelinePlayback] Missing audio file: ${sourceFilePath}`);
        return;
      }

      // Resume context if suspended (needed in some browsers before decode)
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
      this.decodedBuffers.set(sourceFilePath, audioBuffer);
      console.log(`[TimelinePlayback] Decoded: ${sourceFilePath}`);
    } catch (err) {
      console.error(`[TimelinePlayback] Failed to decode ${sourceFilePath}:`, err);
    }
  }

  /**
   * Plays the timeline from sample 0
   */
  async play(): Promise<void> {
    if (this.isPlaying) this.stop();

    const state = DesktopProjectService.getProjectState();
    if (!state) return;

    await this.loadTimeline(); // Ensure all clips are loaded

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    const startTime = this.audioContext.currentTime + 0.1; // Slight scheduling buffer

    for (const track of state.tracks) {
      if (track.type !== 'audio' || track.lanes.length === 0) continue;
      
      const activeLane = track.lanes[0];
      for (const region of activeLane.regions) {
        for (const clip of region.clips) {
          const buffer = this.decodedBuffers.get(clip.sourceFilePath);
          if (buffer) {
            const source = this.audioContext.createBufferSource();
            source.buffer = buffer;
            
            // Gain Node for Fades and Volume
            const gainNode = this.audioContext.createGain();
            gainNode.gain.value = 1.0; // Default

            source.connect(gainNode);
            gainNode.connect(this.audioContext.destination);
            
            const sampleRate = state.metadata.sampleRate || 44100;
            const startSeconds = region.startSample / sampleRate;
            const offsetSeconds = clip.offsetSamples / sampleRate;
            const durationSeconds = clip.durationSamples / sampleRate;
            
            const absoluteStartTime = startTime + startSeconds;

            // Apply Fade In
            if (clip.fadeInSamples && clip.fadeInSamples > 0) {
              const fadeInSec = clip.fadeInSamples / sampleRate;
              gainNode.gain.setValueAtTime(0, absoluteStartTime);
              gainNode.gain.linearRampToValueAtTime(1, absoluteStartTime + fadeInSec);
            }

            // Apply Fade Out
            if (clip.fadeOutSamples && clip.fadeOutSamples > 0) {
              const fadeOutSec = clip.fadeOutSamples / sampleRate;
              gainNode.gain.setValueAtTime(1, absoluteStartTime + durationSeconds - fadeOutSec);
              gainNode.gain.linearRampToValueAtTime(0, absoluteStartTime + durationSeconds);
            }
            
            source.start(absoluteStartTime, offsetSeconds, durationSeconds);
            this.activeSources.push(source);
          }
        }
      }
    }

    this.startTimeOffset = startTime;
    this.isPlaying = true;
    globalEventBus.emit('playback:started', { startTime });
  }

  stop(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch (e) {
        // Source might have already finished
      }
    }
    this.activeSources = [];
    this.isPlaying = false;
    globalEventBus.emit('playback:stopped');
  }
}

export const timelinePlaybackService = TimelinePlaybackService.getInstance();
