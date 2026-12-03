import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/secondLightStyles';
import { consolePanel, consoleScreen, consoleButton, hardwareLabel } from '../../utils/consoleStyles';
import { desktopAPI, isDesktop } from '../../utils/electronDesktopApi';
import { dawSessionIntakeService, IntakeScanResult } from '../../services/desktop/dawSessionIntakeService';

export const DAWSessionIntakePanel: React.FC = () => {
  const [scanResult, setScanResult] = useState<IntakeScanResult | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string>('');
  const [importComplete, setImportComplete] = useState(false);

  const handleSelectFolder = async () => {
    if (!isDesktop) return;
    
    const { canceled, filePaths } = await desktopAPI.showOpenDialog({
      title: 'Select DAW Session Folder',
      buttonLabel: 'Scan Session',
      properties: ['openDirectory']
    });

    if (canceled || filePaths.length === 0) return;

    setIsScanning(true);
    setScanResult(null);
    setImportComplete(false);
    setImportProgress('');

    try {
      const result = await dawSessionIntakeService.scanFolder(filePaths[0]);
      setScanResult(result);
    } catch (err) {
      console.error('Scan failed:', err);
    } finally {
      setIsScanning(false);
    }
  };

  const handleImport = async () => {
    if (!scanResult) return;
    setIsImporting(true);
    try {
      await dawSessionIntakeService.importSession(scanResult, (msg) => {
        setImportProgress(msg);
      });
      setImportComplete(true);
    } catch (err) {
      console.error('Import failed:', err);
      setImportProgress('Import failed. Check console.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(consolePanel, "p-6 mb-6")}
    >
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-xl font-bold tracking-widest text-slate-200">DAW Session Intake</h2>
          <p className="text-sm text-slate-400 mt-1">Scan and import assets from Logic Pro X or Pro Tools sessions.</p>
        </div>
        
        <button 
          onClick={handleSelectFolder}
          disabled={isScanning || isImporting}
          className={cn(consoleButton, "bg-indigo-600/20 text-indigo-400 border-indigo-600/50 hover:bg-indigo-600/30")}
        >
          {isScanning ? 'Scanning...' : 'Select Session Folder'}
        </button>
      </div>

      {scanResult && !importComplete && (
        <div className={cn(consoleScreen, "p-4 space-y-4")}>
          <div className="flex justify-between items-center border-b border-slate-700/50 pb-2">
            <span className="text-sm font-bold text-slate-300">Detected Format: <span className="text-emerald-400">{scanResult.dawType}</span></span>
            <span className="text-xs text-slate-500">Assets Found: {scanResult.assets.length}</span>
          </div>
          
          <div className="max-h-40 overflow-y-auto space-y-1 pr-2">
            {scanResult.assets.map((asset, i) => (
              <div key={i} className="flex justify-between text-xs items-center p-1 hover:bg-slate-800/50 rounded">
                <span className="text-slate-400 truncate w-2/3" title={asset.filename}>{asset.filename}</span>
                <span className="text-indigo-400 font-mono bg-indigo-900/30 px-2 py-0.5 rounded">{asset.category}</span>
              </div>
            ))}
          </div>

          <div className="pt-2">
            <button 
              onClick={handleImport}
              disabled={isImporting || scanResult.assets.length === 0}
              className={cn(consoleButton, "w-full bg-emerald-600/20 text-emerald-400 border-emerald-600/50 hover:bg-emerald-600/30")}
            >
              {isImporting ? 'Importing Assets...' : 'Import to ESL Project'}
            </button>
          </div>
          
          {importProgress && (
            <p className="text-xs text-center text-slate-400 font-mono mt-2">{importProgress}</p>
          )}
        </div>
      )}

      {importComplete && (
        <div className="mt-4 p-4 bg-emerald-900/20 border border-emerald-700/50 rounded-md text-center">
          <p className="text-sm font-mono text-emerald-400">✅ Session Successfully Imported to ESL</p>
          <button 
            onClick={() => setScanResult(null)}
            className="text-xs text-slate-400 hover:text-slate-200 mt-2 underline"
          >
            Import Another
          </button>
        </div>
      )}
    </motion.div>
  );
};
