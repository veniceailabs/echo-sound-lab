import { ESLStudio } from '../../types';
import { globalEventBus } from '../EventBus';
import { studioGraphService } from './StudioGraphService';

// In a real desktop app, this would use the main process to save to AppData or Documents/ESL/Studios.
// For this mock v0, we will persist the global studio profile to localStorage to simulate a machine-wide setting.
const STUDIO_STORAGE_KEY = 'esl_global_studio_profile';

export class GlobalStudioService {
  private static instance: GlobalStudioService;
  private activeStudio: ESLStudio | null = null;

  private constructor() {
    this.initStudio();
  }

  static getInstance(): GlobalStudioService {
    if (!GlobalStudioService.instance) {
      GlobalStudioService.instance = new GlobalStudioService();
    }
    return GlobalStudioService.instance;
  }

  private initStudio() {
    try {
      const stored = localStorage.getItem(STUDIO_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        parsed.studioGraph = studioGraphService.deriveGraph(parsed);
        this.activeStudio = parsed;
      } else {
        const defaultStudio = this.createDefaultStudio();
        defaultStudio.studioGraph = studioGraphService.deriveGraph(defaultStudio);
        this.activeStudio = defaultStudio;
        this.saveStudio(this.activeStudio);
      }
    } catch (e) {
      console.error('Failed to load global studio profile', e);
      this.activeStudio = this.createDefaultStudio();
    }
  }

  private createDefaultStudio(): ESLStudio {
    return {
      version: '1.0.0',
      id: `studio_default_${Date.now()}`,
      name: 'My Studio',
      hardware: {
        audioInterface: 'Built-in Audio',
        microphone: 'Generic Condenser',
        headphones: 'Studio Monitors',
        monitors: 'None',
      },
      acoustics: {
        roomType: 'untreated',
        noiseFloorDb: -50,
        description: 'Bedroom setup',
      },
      defaultVocalChain: ['EQ', 'Compressor'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  getActiveStudio(): ESLStudio {
    if (!this.activeStudio) {
      this.initStudio();
    }
    return this.activeStudio!;
  }

  updateActiveStudio(studio: ESLStudio) {
    studio.updatedAt = new Date().toISOString();
    studio.studioGraph = studioGraphService.deriveGraph(studio);
    this.activeStudio = studio;
    this.saveStudio(studio);
    globalEventBus.emit('studio:stateChanged', studio);
  }

  private saveStudio(studio: ESLStudio) {
    try {
      localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(studio));
    } catch (e) {
      console.error('Failed to save global studio profile', e);
    }

    // Mirror to disk on desktop. This previously called
    // `window.electronDesktop.writeProjectFile(...)`; the preload exposes
    // `electronAPI` and `eslNative`, never `electronDesktop`, so the branch was
    // always false and the studio profile was never written to disk.
    void this.mirrorStudioToDisk(studio);
  }

  /**
   * Best-effort desktop mirror of the studio profile. Failures are reported but
   * never thrown: localStorage above is the authoritative write, and a desktop
   * filesystem problem must not fail the save.
   */
  private async mirrorStudioToDisk(studio: ESLStudio): Promise<void> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return; // browser build

    try {
      const base = await api.getPath('userData');
      const dir = `${base}/Studios`;
      await api.mkdir(dir);
      const safeName = studio.name.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_.-]/g, '');
      await api.writeFile(`${dir}/${safeName}.esls`, JSON.stringify(studio, null, 2));
    } catch (e) {
      console.warn('[GlobalStudioService] Desktop mirror of studio profile failed', e);
    }
  }
}

export const globalStudioService = GlobalStudioService.getInstance();
