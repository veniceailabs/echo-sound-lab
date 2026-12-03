import React, { useEffect, useState } from 'react';
import { ResearchPacket, ResearchPacketService } from '../../services/knowledge/researchPacketService';

interface EvidenceDashboardProps {
  onClose: () => void;
}

export const EvidenceDashboard: React.FC<EvidenceDashboardProps> = ({ onClose }) => {
  const [packet, setPacket] = useState<ResearchPacket | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    ResearchPacketService.generatePacket().then(p => {
      setPacket(p);
      setLoading(false);
    });
  }, []);

  if (loading) {
    return <div className="p-8 text-gray-400">Loading Evidence Lab...</div>;
  }

  if (!packet) return null;

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `esl-research-packet-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-gray-900 text-white min-h-screen p-8">
      <div className="max-w-6xl mx-auto">
        
        <div className="flex justify-between items-end mb-8 border-b border-gray-800 pb-6">
          <div>
            <h1 className="text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-400 to-teal-500 mb-2">
              Evidence Lab
            </h1>
            <p className="text-gray-400 font-mono text-sm">{packet.metadata.disclaimer}</p>
          </div>
          <div className="text-right">
            <p className="text-gray-500 font-mono text-xs mb-2">Rules Version: {packet.metadata.engineeringRulesVersion}</p>
            <button 
              onClick={onClose}
              className="bg-gray-800 hover:bg-gray-700 border border-gray-700 px-4 py-2 rounded text-sm font-semibold transition-colors mr-2"
            >
              Close
            </button>
            <button 
              onClick={handleExport}
              className="bg-gray-800 hover:bg-gray-700 border border-gray-700 px-4 py-2 rounded text-sm font-semibold transition-colors"
            >
              Export Research Packet (JSON)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          
          {/* Corpus Gate Card */}
          <div className="bg-gray-800 border border-gray-700 p-6 rounded-lg shadow-xl">
            <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-blue-500"></span> Corpus Gate
            </h3>
            {packet.reports.benchmarkCorpus ? (
              <div className="space-y-2 text-sm text-gray-300">
                <p><span className="text-gray-500 w-32 inline-block">Version:</span> {packet.reports.benchmarkCorpus.metadata.version}</p>
                <p><span className="text-gray-500 w-32 inline-block">Evaluated:</span> <span className="font-mono text-white">{packet.reports.benchmarkCorpus.metrics.totalEvaluated}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Accepted:</span> <span className="font-mono text-emerald-400">{packet.reports.benchmarkCorpus.metrics.acceptedCount}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Rejected:</span> <span className="font-mono text-red-400">{packet.reports.benchmarkCorpus.metrics.rejectedCount}</span></p>
              </div>
            ) : (
              <p className="text-gray-500 italic">Data Unavailable</p>
            )}
          </div>

          {/* Objective Benchmarks Card */}
          <div className="bg-gray-800 border border-gray-700 p-6 rounded-lg shadow-xl">
            <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-purple-500"></span> Objective Benchmarks
            </h3>
            {packet.reports.objectiveBenchmark ? (
              <div className="space-y-2 text-sm text-gray-300">
                <p><span className="text-gray-500 w-32 inline-block">Mode:</span> <span className="bg-orange-900/50 text-orange-400 px-2 py-0.5 rounded text-xs">{packet.reports.objectiveBenchmark.metadata.dataMode}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Passes:</span> <span className="font-mono text-emerald-400">{packet.reports.objectiveBenchmark.metrics.overallPasses}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Warnings:</span> <span className="font-mono text-yellow-400">{packet.reports.objectiveBenchmark.metrics.overallWarnings}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Fails:</span> <span className="font-mono text-red-400">{packet.reports.objectiveBenchmark.metrics.overallFails}</span></p>
              </div>
            ) : (
              <p className="text-gray-500 italic">Data Unavailable</p>
            )}
          </div>

          {/* Blind Listening Card */}
          <div className="bg-gray-800 border border-gray-700 p-6 rounded-lg shadow-xl">
            <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-pink-500"></span> Blind Listening
            </h3>
            {packet.reports.blindListening ? (
              <div className="space-y-2 text-sm text-gray-300">
                <p><span className="text-gray-500 w-32 inline-block">Mode:</span> <span className="bg-orange-900/50 text-orange-400 px-2 py-0.5 rounded text-xs">{packet.reports.blindListening.metadata.dataMode}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Total Votes:</span> <span className="font-mono text-white">{packet.reports.blindListening.results.totalVotes}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">ESL Win Rate:</span> <span className="font-mono text-emerald-400">{packet.reports.blindListening.results.preferenceRates.esl.toFixed(1)}%</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Ref Win Rate:</span> <span className="font-mono text-blue-400">{packet.reports.blindListening.results.preferenceRates.reference.toFixed(1)}%</span></p>
              </div>
            ) : (
              <p className="text-gray-500 italic">Data Unavailable</p>
            )}
          </div>

          {/* Knowledge Graph Card */}
          <div className="bg-gray-800 border border-gray-700 p-6 rounded-lg shadow-xl">
            <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-teal-500"></span> Knowledge Graph
            </h3>
            {packet.reports.knowledgeGraph ? (
              <div className="space-y-2 text-sm text-gray-300">
                <p><span className="text-gray-500 w-32 inline-block">Mode:</span> <span className="bg-orange-900/50 text-orange-400 px-2 py-0.5 rounded text-xs">{packet.reports.knowledgeGraph.metadata.dataMode}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Total Nodes:</span> <span className="font-mono text-white">{packet.reports.knowledgeGraph.graphStats.totalNodes}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Total Edges:</span> <span className="font-mono text-white">{packet.reports.knowledgeGraph.graphStats.totalEdges}</span></p>
                <p><span className="text-gray-500 w-32 inline-block">Rule Candidates:</span> <span className="font-mono text-purple-400">{packet.reports.knowledgeGraph.graphStats.ruleCandidates}</span></p>
              </div>
            ) : (
              <p className="text-gray-500 italic">Data Unavailable</p>
            )}
          </div>

        </div>
      </div>
    </div>
  );
};
