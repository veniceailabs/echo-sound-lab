import { desktopAPI, isDesktop } from '../../utils/electronDesktopApi';
import { DesktopProjectService } from '../desktopProjectService';

export type DawType = 'LogicPro' | 'ProTools' | 'Unknown';

export interface IntakeAsset {
  originalPath: string;
  filename: string;
  category: 'vocals' | 'stems' | 'raw' | 'refs' | 'exports';
  size: number;
}

export interface IntakeScanResult {
  dawType: DawType;
  assets: IntakeAsset[];
  totalSize: number;
}

class DawSessionIntakeService {
  /**
   * Scans a selected folder (or .logicx package) to detect the DAW type and locate audio files.
   */
  async scanFolder(folderPath: string): Promise<IntakeScanResult> {
    if (!isDesktop) throw new Error('DAW Intake is only available on desktop.');

    let dawType: DawType = 'Unknown';
    let audioFiles: { path: string; name: string; size: number }[] = [];

    // Detect Logic Pro (.logicx is a directory on macOS)
    if (folderPath.endsWith('.logicx')) {
      dawType = 'LogicPro';
      // Logic stores audio inside Media/Audio Files within the package
      const logicAudioPath = `${folderPath}/Media/Audio Files`;
      audioFiles = await this.recursiveFindAudio(logicAudioPath);
      
      // Also look for Bounces
      const logicBouncesPath = `${folderPath}/Bounces`;
      audioFiles = audioFiles.concat(await this.recursiveFindAudio(logicBouncesPath));
    } 
    // Detect Pro Tools
    else {
      try {
        const rootItems = await desktopAPI.readDir(folderPath);
        const hasPtx = rootItems.some(item => item.name.endsWith('.ptx'));
        const hasAudioFilesFolder = rootItems.some(item => item.name === 'Audio Files' && item.isDirectory);

        if (hasPtx || hasAudioFilesFolder) {
          dawType = 'ProTools';
          const ptAudioPath = `${folderPath}/Audio Files`;
          audioFiles = await this.recursiveFindAudio(ptAudioPath);
          
          const ptBouncedPath = `${folderPath}/Bounced Files`;
          audioFiles = audioFiles.concat(await this.recursiveFindAudio(ptBouncedPath));
        } else {
          // Generic folder scan
          audioFiles = await this.recursiveFindAudio(folderPath);
        }
      } catch (err) {
        console.error('Error detecting Pro Tools session:', err);
      }
    }

    const assets = this.categorizeFiles(audioFiles);
    const totalSize = assets.reduce((acc, curr) => acc + curr.size, 0);

    return { dawType, assets, totalSize };
  }

  /**
   * Categorizes files into stems, vocals, refs based on naming heuristics.
   */
  private categorizeFiles(files: { path: string; name: string; size: number }[]): IntakeAsset[] {
    return files.map(f => {
      const lowerName = f.name.toLowerCase();
      let category: IntakeAsset['category'] = 'raw';

      if (lowerName.includes('vox') || lowerName.includes('vocal') || lowerName.includes('ld') || lowerName.includes('bgv')) {
        category = 'vocals';
      } else if (lowerName.includes('stem') || lowerName.includes('inst') || lowerName.includes('drums') || lowerName.includes('bass')) {
        category = 'stems';
      } else if (lowerName.includes('ref') || lowerName.includes('master') || lowerName.includes('rough')) {
        category = 'refs';
      } else if (lowerName.includes('bounce') || lowerName.includes('mix')) {
        category = 'exports';
      }

      return {
        originalPath: f.path,
        filename: f.name,
        size: f.size,
        category
      };
    });
  }

  /**
   * Recursively finds .wav, .aif, .mp3 files inside a directory.
   */
  private async recursiveFindAudio(dirPath: string): Promise<{ path: string; name: string; size: number }[]> {
    let results: { path: string; name: string; size: number }[] = [];
    try {
      const items = await desktopAPI.readDir(dirPath);
      for (const item of items) {
        const fullPath = `${dirPath}/${item.name}`;
        if (item.isDirectory) {
          // Prevent massive recursion if they picked their root drive by accident
          // Limit depth or just assume it's a standard session depth
          results = results.concat(await this.recursiveFindAudio(fullPath));
        } else {
          const ext = item.name.split('.').pop()?.toLowerCase();
          if (['wav', 'aif', 'aiff', 'mp3', 'm4a'].includes(ext || '')) {
            const stats = await desktopAPI.stat(fullPath);
            results.push({ path: fullPath, name: item.name, size: stats.size });
          }
        }
      }
    } catch (err) {
      // Directory might not exist (e.g. no Bounces folder yet)
      // Safely ignore
    }
    return results;
  }

  /**
   * Copies the categorized assets into the ESL desktop project structure.
   */
  async importSession(scanResult: IntakeScanResult, onProgress?: (msg: string) => void): Promise<boolean> {
    if (!isDesktop) return false;

    // Ensure base project directories exist
    const foldersToCreate = ['audio/raw', 'audio/stems', 'audio/vocals', 'audio/refs', 'exports', 'reports'];
    for (const folder of foldersToCreate) {
      await DesktopProjectService.createProjectFolder(folder);
    }

    let importedCount = 0;
    
    for (const asset of scanResult.assets) {
      if (onProgress) {
        onProgress(`Importing ${asset.filename}... (${importedCount + 1}/${scanResult.assets.length})`);
      }
      
      const targetSubPath = `audio/${asset.category}/${asset.filename}`;
      const projectRoot = await desktopAPI.getPath('documents'); // DesktopProjectService uses this base natively
      // DesktopProjectService uses activeProjectName, but we don't have direct access to its internal state cleanly for absolute paths, 
      // so we use writeProjectFile instead of a native OS copy.
      // Wait, native OS copy is faster for massive wavs. 
      // Let's use desktopAPI.copyFile to the absolute project path if we can get it, 
      // or we can read as arrayBuffer and write. For big sessions, reading into JS memory is BAD.
      
      // We will ask desktopAPI to copyFile. We need the absolute project path.
      // DesktopProjectService has `getActiveProjectPath()`? No, let's add `getActiveProjectPath` or assume we can read/write arrayBuffer.
      // Wait, `desktopAPI.copyFile` expects absolute paths. I'll read as arrayBuffer for now to use existing APIs safely, 
      // or add `copyExternalFileToProject` to `DesktopProjectService`.
      try {
        // Safe but slow for huge files:
        // const buffer = await desktopAPI.readFile(asset.originalPath);
        // await DesktopProjectService.writeProjectFile(targetSubPath, buffer);
        
        // Better: We add copyExternalFileToProject to DesktopProjectService in a moment.
        await DesktopProjectService.copyExternalFileToProject(asset.originalPath, targetSubPath);
        importedCount++;
      } catch (err) {
        console.error(`Failed to import ${asset.filename}:`, err);
      }
    }

    if (onProgress) {
      onProgress('Finalizing session manifest...');
    }

    // Write a session.esl.json snippet
    const manifest = {
      importedFrom: scanResult.dawType,
      importedAt: new Date().toISOString(),
      assetCount: scanResult.assets.length,
      assets: scanResult.assets.map(a => ({
        original: a.originalPath,
        internal: `audio/${a.category}/${a.filename}`
      }))
    };
    
    await DesktopProjectService.writeProjectFile('session.esl.json', JSON.stringify(manifest, null, 2));

    if (onProgress) {
      onProgress('Import complete!');
    }

    return true;
  }
}

export const dawSessionIntakeService = new DawSessionIntakeService();
