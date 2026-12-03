import { isDesktop, desktopAPI } from '../utils/electronDesktopApi';
import { ESLProject, SessionMetadata } from '../types';
import { globalEventBus } from './EventBus';

export class DesktopProjectService {
  private static readonly RECENT_PROJECTS_KEY = 'esl_recent_projects';
  private static activeProjectPath: string | null = null;
  private static activeSession: ESLProject | null = null;

  /**
   * Initializes a new desktop project directory structure.
   * Prompts the user to select a folder if one isn't provided.
   */
  static async createProject(projectName: string): Promise<string | null> {
    if (!isDesktop) return null;

    try {
      const defaultDocs = await desktopAPI.getPath('documents');
      const defaultPath = `${defaultDocs}/Echo Sound Lab Projects/${projectName}`;

      const { canceled, filePath } = await desktopAPI.showSaveDialog({
        title: 'Save New Project',
        defaultPath,
        buttonLabel: 'Create Project',
        properties: ['createDirectory']
      });

      if (canceled || !filePath) return null;

      // Create internal folder structure (Song.esl/)
      await desktopAPI.mkdir(filePath);
      
      // Audio
      await desktopAPI.mkdir(`${filePath}/Audio`);
      await desktopAPI.mkdir(`${filePath}/Audio/Recorded`);
      await desktopAPI.mkdir(`${filePath}/Audio/Stems`);
      await desktopAPI.mkdir(`${filePath}/Audio/Mixdowns`);
      await desktopAPI.mkdir(`${filePath}/Audio/Masters`);

      // Engineering Receipts
      await desktopAPI.mkdir(`${filePath}/Analysis`);
      await desktopAPI.mkdir(`${filePath}/Knowledge`);
      await desktopAPI.mkdir(`${filePath}/Reports`);
      
      // Session State
      await desktopAPI.mkdir(`${filePath}/History`);
      await desktopAPI.mkdir(`${filePath}/Cache`);
      await desktopAPI.mkdir(`${filePath}/Cache/Waveforms`);
      await desktopAPI.mkdir(`${filePath}/Plugins`);
      await desktopAPI.mkdir(`${filePath}/Artwork`);

      const metadata: SessionMetadata = {
        artist: 'Unknown Artist',
        songName: projectName,
        bpm: 120,
        keySignature: 'C Major',
        timeSignature: [4, 4],
        sampleRate: 44100,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const session: ESLProject = {
        version: '2.0.0',
        metadata,
        tracks: [],
        markers: []
      };

      await desktopAPI.writeFile(
        `${filePath}/project.esl.json`,
        JSON.stringify(session, null, 2)
      );

      this.addRecentProject(filePath);
      this.activeProjectPath = filePath;
      this.activeSession = session;
      return filePath;

    } catch (e) {
      console.error('Failed to create project:', e);
      return null;
    }
  }

  /**
   * Opens an existing project
   */
  static async openProject(): Promise<{ path: string, session: ESLProject } | null> {
    if (!isDesktop) return null;

    const { canceled, filePaths } = await desktopAPI.showOpenDialog({
      title: 'Open Echo Sound Lab Project',
      filters: [{ name: 'ESL Project', extensions: ['esl.json'] }],
      properties: ['openFile']
    });

    if (canceled || filePaths.length === 0) return null;

    const sessionPath = filePaths[0];
    return await this.loadSessionFile(sessionPath);
  }

  /**
   * Internal helper to load and parse a session file, and update recent projects
   */
  static async loadSessionFile(sessionPath: string): Promise<{ path: string, session: ESLProject } | null> {
    if (!isDesktop) return null;
    try {
      const data = await desktopAPI.readFile(sessionPath, 'utf-8');
      const session = JSON.parse(data) as ESLProject;
      
      const projectPath = sessionPath.replace('/project.esl.json', '').replace('/session.esl.json', '');
      this.addRecentProject(projectPath);
      this.activeProjectPath = projectPath;
      this.activeSession = session;
      
      return { path: projectPath, session };
    } catch (e) {
      console.error('Failed to load project session:', e);
      return null;
    }
  }

  /**
   * Prompts the user to pick an audio file and copies it into the project's audio/ folder (if projectPath provided)
   * Returns the buffer and path
   */
  static async importAudioFile(): Promise<{ buffer: ArrayBuffer, name: string } | null> {
    if (!isDesktop) return null;

    const { canceled, filePaths } = await desktopAPI.showOpenDialog({
      title: 'Import Audio File',
      filters: [{ name: 'Audio Files', extensions: ['wav', 'mp3', 'aif', 'aiff'] }],
      properties: ['openFile']
    });

    if (canceled || filePaths.length === 0) return null;

    const filePath = filePaths[0];
    const name = filePath.split('/').pop() || 'imported_audio.wav';
    
    // Read file as buffer
    const buffer = await desktopAPI.readFile(filePath, 'buffer');
    
    // Convert Node Buffer to ArrayBuffer
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

    return { buffer: arrayBuffer, name };
  }

  // --- Active Project I/O ---

  static getActiveProjectPath(): string | null {
    if (typeof window !== 'undefined' && (window as any).ESL_TEST_MODE) return '/tmp/QA_Project';
    return this.activeProjectPath;
  }

  static getProjectState(): ESLProject | null {
    if (typeof window !== 'undefined' && (window as any).ESL_TEST_MODE) {
      if (!this.activeSession) {
        // Mock state for QA
        this.activeSession = {
          version: '2.0.0',
          metadata: { artist: 'QA', songName: 'QA Test', bpm: 120, keySignature: 'C', timeSignature: [4,4], sampleRate: 44100, createdAt: '', updatedAt: '' },
          tracks: [],
          markers: []
        };
      }
    }
    return this.activeSession;
  }

  static async updateProjectState(newState: ESLProject): Promise<boolean> {
    this.activeSession = newState;
    const json = JSON.stringify(newState, null, 2);
    const success = await this.writeProjectFile('project.esl.json', json);
    if (success) {
      globalEventBus.emit('project:stateChanged', newState);
    }
    return success;
  }

  static async createProjectFolder(subPath: string): Promise<boolean> {
    const projectPath = this.getActiveProjectPath();
    if (!isDesktop || !projectPath) return false;
    try {
      if (projectPath !== '/tmp/QA_Project') {
        await desktopAPI.mkdir(`${projectPath}/${subPath}`);
      }
      return true;
    } catch (e) {
      console.error(`Failed to create folder ${subPath}:`, e);
      return false;
    }
  }

  static async writeProjectFile(subPath: string, data: any): Promise<boolean> {
    const projectPath = this.getActiveProjectPath();
    if (!isDesktop || !projectPath) return false;
    try {
      if (projectPath !== '/tmp/QA_Project') {
        await desktopAPI.writeFile(`${projectPath}/${subPath}`, data);
      }
      return true;
    } catch (e) {
      console.error(`Failed to write file ${subPath}:`, e);
      return false;
    }
  }

  static async readProjectFileBuffer(subPath: string): Promise<ArrayBuffer | null> {
    const projectPath = this.getActiveProjectPath();
    if (!isDesktop || !projectPath) return null;
    try {
      if (projectPath === '/tmp/QA_Project') return null; // Mock for QA
      const buffer = await desktopAPI.readFile(`${projectPath}/${subPath}`, 'buffer');
      // Convert node Buffer to ArrayBuffer
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    } catch (e) {
      console.error(`Failed to read file buffer ${subPath}:`, e);
      return null;
    }
  }

  static async copyExternalFileToProject(srcPath: string, destSubPath: string): Promise<boolean> {
    const projectPath = this.getActiveProjectPath();
    if (!isDesktop || !projectPath) return false;
    try {
      if (projectPath !== '/tmp/QA_Project') {
        await desktopAPI.copyFile(srcPath, `${projectPath}/${destSubPath}`);
      }
      return true;
    } catch (e) {
      console.error(`Failed to copy file to ${destSubPath}:`, e);
      return false;
    }
  }

  // --- Recent Projects Cache ---

  static getRecentProjects(): string[] {
    const data = localStorage.getItem(this.RECENT_PROJECTS_KEY);
    return data ? JSON.parse(data) : [];
  }

  private static addRecentProject(projectPath: string) {
    let recents = this.getRecentProjects();
    recents = recents.filter(p => p !== projectPath); // remove duplicate
    recents.unshift(projectPath); // add to top
    if (recents.length > 10) recents = recents.slice(0, 10); // keep max 10
    localStorage.setItem(this.RECENT_PROJECTS_KEY, JSON.stringify(recents));
  }
}
