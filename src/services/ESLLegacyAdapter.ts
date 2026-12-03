import { DesktopProjectService } from './desktopProjectService';
import { ESLProject, SessionTrack } from '../types';
import { globalEventBus } from './EventBus';

/**
 * ESLLegacyAdapter
 * 
 * Implements the Strangler Migration pattern.
 * This class provides legacy interfaces to the React UI while proxying
 * state management down to the new ESL 2.0 Foundation engine.
 */
export class ESLLegacyAdapter {
  private static instance: ESLLegacyAdapter;

  private constructor() {
    // Listen for project loads
    globalEventBus.on('project:loaded', (project: ESLProject) => {
      console.log('[LegacyAdapter] Synchronized with new project state', project.version);
    });
  }

  static getInstance(): ESLLegacyAdapter {
    if (!ESLLegacyAdapter.instance) {
      ESLLegacyAdapter.instance = new ESLLegacyAdapter();
    }
    return ESLLegacyAdapter.instance;
  }

  /**
   * LEGACY: Get active project stems
   * Maps to the new Timeline Tracks where type === 'audio'
   */
  async getLegacyStems(): Promise<string[]> {
    const project = await DesktopProjectService.openProject(); // Note: in real use, we'd query active state
    if (!project) return [];

    return project.session.tracks
      .filter((t: SessionTrack) => t.type === 'audio')
      .map((t: SessionTrack) => t.name);
  }

  /**
   * LEGACY: Add a stem to the project
   * Maps to creating a new Track -> Lane -> Region -> Clip in the new model
   */
  async addLegacyStem(filePath: string, name: string): Promise<void> {
    console.log(`[LegacyAdapter] Intercepting stem upload: ${name}`);
    // Future: Delegate to SessionEngine.createTrackFromAudio(filePath)
    
    globalEventBus.emit('legacy:stemAdded', { filePath, name });
  }

  /**
   * LEGACY: Set master export path
   */
  async setMasterExportPath(path: string): Promise<void> {
    console.log(`[LegacyAdapter] Setting master export path: ${path}`);
    globalEventBus.emit('legacy:masterExportSet', path);
  }
}

export const legacyAdapter = ESLLegacyAdapter.getInstance();
