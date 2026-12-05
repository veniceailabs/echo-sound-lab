import React, { useState, useRef, useEffect } from 'react';
import {
  interpretStudioCommand,
  type StudioCommandProposal,
} from '../services/studioCommandInterpreter';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  proposal?: StudioCommandProposal;
}

// Internal knowledge base — wired to app context at runtime via props
// (props are optional so it renders safely even without context)
export interface ChatInterfaceProps {
  readOnly?: boolean;
  currentLufs?: number | null;
  currentTruePeak?: number | null;
  currentTrackTitle?: string | null;
  currentPhase?: string | null;
  hasReference?: boolean;
  albumTrackCount?: number | null;
  eliteProfile?: string | null;
  onRunAutoMix?: () => void | Promise<void>;
  onRunFullStudioAutoMix?: () => void | Promise<void>;
  onUndo?: () => boolean | void | Promise<boolean | void>;
  onExportMaster?: (format: 'wav' | 'mp3') => void | Promise<void>;
  onOpenAdvancedControls?: () => void;
}

// Informational replies are intentionally local and bounded. Production work
// goes through the deterministic proposal layer above, never an opaque model.
function getLocalResponse(userMsg: string, props: ChatInterfaceProps): string {
  return heuristicResponse(userMsg.toLowerCase(), props);
}

function heuristicResponse(msg: string, props: ChatInterfaceProps): string {
  const lufs = props.currentLufs;
  const peak = props.currentTruePeak;
  const title = props.currentTrackTitle;

  // Loudness questions
  if (/lufs|loudness|volume|loud/.test(msg)) {
    if (lufs != null) {
      const diff = lufs - (-14);
      if (diff > 2) return `Your integrated loudness is ${lufs.toFixed(1)} LUFS, ${diff.toFixed(1)} LU above ESL's selected -14 LUFS session target. Pull back the input trim or loosen compression before relying on the output ceiling.`;
      if (diff < -3) return `Your integrated loudness is ${lufs.toFixed(1)} LUFS, ${Math.abs(diff).toFixed(1)} LU below ESL's selected -14 LUFS session target. Add level only after checking that the mix still has headroom.`;
      return `Your integrated loudness is ${lufs.toFixed(1)} LUFS, close to ESL's selected -14 LUFS session target. Confirm the target against your distributor and destination before release.`;
    }
    return 'Load a track and I can report ESL\'s local LUFS measurement. Choose delivery targets deliberately and verify the current destination specification before release.';
  }

  // True peak questions
  if (/peak|clip|clipping|true peak|ceiling/.test(msg)) {
    if (peak != null) {
      if (peak > -1) return `ESL's estimated inter-sample peak is ${peak.toFixed(1)} dBFS, above the selected -1 dBFS ceiling. Render with more headroom, then listen for limiter damage.`;
      return `ESL's estimated inter-sample peak is ${peak.toFixed(1)} dBFS, below the selected -1 dBFS ceiling. This is a local safety estimate, so it still needs a final delivery check.`;
    }
    return 'ESL uses a 4x interpolated inter-sample peak estimate for local safety. It is not a certified true-peak or platform-compliance measurement.';
  }

  // Style-direction questions
  if (/dre|40|drake|manny|ryan|lewis|punch|surgical|bass|sub|mono|atmospheric|underwater|submerged|glue|color|warm|saturat|contrast|dynamic|verse|chorus/.test(msg)) {
    return 'Use a creative direction as a starting point, not a claim that ESL can reproduce another engineer. Open the manual controls to set low-end mono discipline, transient shape, tonal balance, saturation, width, and macro dynamics on your actual session.';
  }

  // Album mode questions
  if (/album|ddp|cue|sequence|master.*album|album.*master/.test(msg)) {
    return 'Album work needs track order, intended gaps, shared tonal direction, loudness consistency, and listening review across transitions. ESL can prepare the session and candidate exports, but album delivery remains blocked until each transition and destination format are verified.';
  }

  // Stem/mix questions
  if (/stem|vocal|beat|instrumental|separate|hpss/.test(msg)) {
    return 'For a real stem session, load the aligned vocal and instrumental files, review their classification, then use the tracking/mix tools before mastering. Separation and automatic vocal decisions must be inspected against the actual audio; ESL should never represent an inferred stem as a clean source recording.';
  }

  // Workflow questions
  if (/how|workflow|start|begin|step|process/.test(msg)) {
    const track = title ? `on "${title}"` : 'on your track';
    return `ESL workflow ${track}: 1) Load audio or aligned stems. 2) Inspect the local measurements and set intent. 3) Use a text plan, optional voice transcript, or manual controls to prepare a candidate. 4) A/B at matched loudness. 5) Complete listening and translation checks before export.`;
  }

  // Generic fallback
  return 'Ask about local loudness measurements, estimated inter-sample peak, stem workflow, album review, or manual controls. Text commands create reviewable actions; no audio changes happen until you approve them.';
}

const SUGGESTIONS = [
  'Is my loudness close to my target?',
  'Open the advanced mixer controls',
  'How do I master an album?',
  'What is estimated inter-sample peak?',
  'How should I prepare vocal stems?',
];

export default function ChatInterface(props: ChatInterfaceProps) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'init',
      role: 'assistant',
      content: "I'm Echo, your local session assistant. Ask about measurements, stems, album review, or use a text command to propose a mix, master, export, or manual-control action.",
      timestamp: Date.now(),
    }
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [runningProposalId, setRunningProposalId] = useState<string | null>(null);
  const [completedProposalIds, setCompletedProposalIds] = useState<Set<string>>(() => new Set());
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function sendMessage(text: string) {
    if (!text.trim() || loading) return;
    const userMsg: Message = { id: `u_${Date.now()}`, role: 'user', content: text.trim(), timestamp: Date.now() };
    setMessages(prev => [...prev, userMsg]);
    setInput('');

    const proposal = props.readOnly ? null : interpretStudioCommand(text, {
      trackName: props.currentTrackTitle,
      hasReference: props.hasReference,
      albumTrackCount: props.albumTrackCount,
    });

    if (proposal) {
      const aMsg: Message = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: proposal.summary,
        timestamp: Date.now(),
        proposal,
      };
      setMessages(prev => [...prev, aMsg]);
      inputRef.current?.focus();
      return;
    }

    setLoading(true);

    try {
      const response = getLocalResponse(text, props);
      const aMsg: Message = { id: `a_${Date.now()}`, role: 'assistant', content: response, timestamp: Date.now() };
      setMessages(prev => [...prev, aMsg]);
    } catch (e) {
      setMessages(prev => [...prev, { id: `e_${Date.now()}`, role: 'assistant', content: 'Something went wrong. Try again.', timestamp: Date.now() }]);
    } finally {
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  async function applyProposal(proposal: StudioCommandProposal) {
    if (proposal.status !== 'ready' || runningProposalId || completedProposalIds.has(proposal.id)) return;

    setRunningProposalId(proposal.id);
    try {
      switch (proposal.kind) {
        case 'mix':
          await props.onRunAutoMix?.();
          break;
        case 'master':
          await props.onRunFullStudioAutoMix?.();
          break;
        case 'undo':
          await props.onUndo?.();
          break;
        case 'export_wav':
          await props.onExportMaster?.('wav');
          break;
        case 'export_mp3':
          await props.onExportMaster?.('mp3');
          break;
        case 'open_controls':
          props.onOpenAdvancedControls?.();
          break;
        default:
          return;
      }

      setCompletedProposalIds((previous) => new Set(previous).add(proposal.id));
      setMessages((previous) => [
        ...previous,
        {
          id: `result_${Date.now()}`,
          role: 'assistant',
          content: proposal.kind === 'open_controls'
            ? 'Opened the hands-on controls. You can adjust the same active chain directly.'
            : 'Action started from this approved plan. Your original session remains available for comparison and undo.',
          timestamp: Date.now(),
        },
      ]);
    } catch (error) {
      setMessages((previous) => [
        ...previous,
        {
          id: `error_${Date.now()}`,
          role: 'assistant',
          content: `I could not start that action: ${(error as Error).message}`,
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setRunningProposalId(null);
      inputRef.current?.focus();
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  }

  return (
    <div className="flex flex-col h-full bg-[#0d0f14] text-white">
      {/* Header */}
      <div className="flex-shrink-0 px-4 py-3 border-b border-white/5 bg-[#0a0c10]">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-orange-500 to-pink-600 flex items-center justify-center shadow-[0_0_12px_rgba(249,115,22,0.4)]">
            <span className="text-xs font-black text-white">E</span>
          </div>
          <div>
            <h3 className="text-sm font-bold text-white leading-tight">Echo Session Assistant</h3>
            <p className="text-[10px] text-white/30 leading-tight">Local context and reviewable actions</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <span className="text-[10px] text-emerald-400">Local</span>
          </div>
        </div>

        {/* Live state pills */}
        {(props.currentLufs != null || props.currentTrackTitle) && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {props.currentTrackTitle && (
              <span className="px-2 py-0.5 bg-white/5 border border-white/10 rounded-full text-[10px] text-white/50 truncate max-w-[120px]">
                🎵 {props.currentTrackTitle}
              </span>
            )}
            {props.currentLufs != null && (
              <span className="px-2 py-0.5 bg-orange-500/10 border border-orange-500/30 rounded-full text-[10px] text-orange-300">
                {props.currentLufs.toFixed(1)} LUFS
              </span>
            )}
            {props.currentTruePeak != null && (
              <span className={`px-2 py-0.5 border rounded-full text-[10px] ${props.currentTruePeak > -1 ? 'bg-red-500/10 border-red-500/30 text-red-300' : 'bg-white/5 border-white/10 text-white/50'}`}>
                {props.currentTruePeak.toFixed(1)} dBFS est.
              </span>
            )}
            {props.eliteProfile && props.eliteProfile !== 'none' && (
              <span className="px-2 py-0.5 bg-violet-500/10 border border-violet-500/30 rounded-full text-[10px] text-violet-300">
                ⚡ {props.eliteProfile}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-white/10">
        {messages.map(msg => (
          <div key={msg.id} className={`flex gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
            {msg.role === 'assistant' && (
              <div className="w-6 h-6 rounded-full bg-gradient-to-br from-orange-500 to-pink-600 flex-shrink-0 flex items-center justify-center mt-0.5">
                <span className="text-[9px] font-black text-white">E</span>
              </div>
            )}
            <div
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-orange-500/20 border border-orange-500/30 text-orange-50 rounded-tr-sm'
                  : 'bg-white/5 border border-white/8 text-slate-200 rounded-tl-sm'
              }`}
            >
              {msg.content}
              {msg.proposal && (
                <div className="mt-3 rounded-xl border border-orange-400/20 bg-black/20 p-3 text-left">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-orange-300">Local action plan</p>
                  <p className="mt-1 text-xs leading-5 text-slate-300">{msg.proposal.detail}</p>
                  <ul className="mt-2 space-y-1 text-xs text-slate-400">
                    {msg.proposal.steps.map((step) => <li key={step}>- {step}</li>)}
                  </ul>
                  {msg.proposal.status === 'ready' ? (
                    <button
                      type="button"
                      onClick={() => applyProposal(msg.proposal!)}
                      disabled={runningProposalId === msg.proposal.id || completedProposalIds.has(msg.proposal.id)}
                      className="mt-3 rounded-lg border border-orange-400/40 bg-orange-500/15 px-3 py-2 text-xs font-semibold text-orange-100 transition-colors hover:bg-orange-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {completedProposalIds.has(msg.proposal.id)
                        ? 'Action started'
                        : runningProposalId === msg.proposal.id
                          ? 'Starting…'
                          : msg.proposal.requiresConfirmation ? 'Review and apply' : 'Open controls'}
                    </button>
                  ) : (
                    <p className="mt-3 text-xs text-amber-200">
                      {msg.proposal.status === 'needs_track'
                        ? 'Load or select a track, then send the command again.'
                        : 'Recording setup will be added as an explicit, permissioned workflow.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex gap-2">
            <div className="w-6 h-6 rounded-full bg-gradient-to-br from-orange-500 to-pink-600 flex-shrink-0 flex items-center justify-center mt-0.5">
              <span className="text-[9px] font-black text-white">E</span>
            </div>
            <div className="bg-white/5 border border-white/8 rounded-2xl rounded-tl-sm px-3 py-2">
              <div className="flex gap-1 items-center">
                <span className="w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></span>
                <span className="w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></span>
                <span className="w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></span>
              </div>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Quick suggestions */}
      {messages.length <= 1 && (
        <div className="flex-shrink-0 px-4 pb-2 flex flex-wrap gap-1.5">
          {SUGGESTIONS.map(s => (
            <button
              key={s}
              onClick={() => sendMessage(s)}
              className="px-2.5 py-1 bg-white/5 hover:bg-white/10 border border-white/10 hover:border-orange-500/30 rounded-full text-[11px] text-white/50 hover:text-white transition-all"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <div className="flex-shrink-0 px-3 pb-3">
        <div className="flex items-end gap-2 bg-white/5 border border-white/10 focus-within:border-orange-500/40 rounded-2xl px-3 py-2 transition-colors">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Echo anything about the mix…"
            rows={1}
            className="flex-1 bg-transparent resize-none text-sm text-white placeholder-white/25 outline-none leading-relaxed max-h-28"
            style={{ scrollbarWidth: 'none' }}
          />
          <button
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || loading}
            className="flex-shrink-0 w-7 h-7 bg-orange-500 hover:bg-orange-400 disabled:opacity-30 disabled:cursor-not-allowed rounded-xl flex items-center justify-center transition-all shadow-[0_0_10px_rgba(249,115,22,0.3)]"
          >
            <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 12h14M12 5l7 7-7 7" />
            </svg>
          </button>
        </div>
        <p className="text-[9px] text-white/15 text-center mt-1.5">Enter to send · Shift+Enter for new line</p>
      </div>
    </div>
  );
}
