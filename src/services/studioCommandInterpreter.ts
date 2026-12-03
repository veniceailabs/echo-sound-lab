export type StudioCommandInputMode = 'text' | 'voice' | 'direct';

export type StudioCommandKind =
  | 'mix'
  | 'master'
  | 'undo'
  | 'export_wav'
  | 'export_mp3'
  | 'open_controls'
  | 'record'
  | 'unknown';

export type StudioCommandStatus = 'ready' | 'needs_track' | 'needs_recording_setup' | 'unknown';

export interface StudioCommandContext {
  trackName?: string | null;
  hasReference?: boolean;
  albumTrackCount?: number | null;
}

export interface StudioCommandProposal {
  id: string;
  inputMode: StudioCommandInputMode;
  kind: StudioCommandKind;
  status: StudioCommandStatus;
  originalInput: string;
  summary: string;
  detail: string;
  steps: string[];
  confidence: number;
  requiresConfirmation: boolean;
}

function normalizedCommand(input: string): string {
  return input.trim().replace(/\s+/g, ' ').toLowerCase();
}

function commandId(kind: StudioCommandKind, input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${kind}-${(hash >>> 0).toString(36)}`;
}

function trackLabel(context: StudioCommandContext): string {
  return context.trackName?.trim() || 'the current track';
}

function needsTrack(
  kind: StudioCommandKind,
  originalInput: string,
  context: StudioCommandContext,
  inputMode: StudioCommandInputMode,
): StudioCommandProposal {
  return {
    id: commandId(kind, originalInput),
    inputMode,
    kind,
    status: 'needs_track',
    originalInput,
    summary: 'Load a track before I create that production action.',
    detail: 'ESL keeps audio operations scoped to an active session so it never applies a mix or master plan to the wrong file.',
    steps: ['Load or select a track', 'Review the proposed action', 'Apply only after confirmation'],
    confidence: 0.99,
    requiresConfirmation: true,
  };
}

function readyProposal(
  kind: Exclude<StudioCommandKind, 'unknown'>,
  originalInput: string,
  context: StudioCommandContext,
  inputMode: StudioCommandInputMode,
): StudioCommandProposal {
  const track = trackLabel(context);

  switch (kind) {
    case 'mix':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: `Prepare a Smart Mix pass for ${track}.`,
        detail: 'ESL will analyze the active track, propose safe processing, and preserve the original so you can A/B and undo.',
        steps: ['Analyze the active track', 'Build a processing plan', 'Render a reversible candidate', 'Measure the result'],
        confidence: 0.96,
        requiresConfirmation: true,
      };
    case 'master':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: `Prepare a Full Studio mastering pass for ${track}.`,
        detail: context.hasReference
          ? 'The loaded reference will inform the analysis. ESL will keep the original available for A/B comparison.'
          : 'No reference is loaded, so ESL will use the session analysis and keep the original available for A/B comparison.',
        steps: ['Inspect dynamics, tone, and headroom', 'Build a mastering chain', 'Render a reversible candidate', 'Run readiness checks'],
        confidence: 0.95,
        requiresConfirmation: true,
      };
    case 'undo':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: 'Undo the last applied processing change.',
        detail: 'This restores the prior saved configuration. No audio is deleted.',
        steps: ['Restore the previous configuration', 'Refresh the active processing chain'],
        confidence: 0.99,
        requiresConfirmation: true,
      };
    case 'export_wav':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: `Export a WAV master for ${track}.`,
        detail: 'The export action creates a new file and keeps the session unchanged.',
        steps: ['Choose the current render', 'Encode lossless WAV', 'Attach the provenance manifest', 'Download the new file'],
        confidence: 0.99,
        requiresConfirmation: true,
      };
    case 'export_mp3':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: `Export a 320 kbps MP3 master for ${track}.`,
        detail: 'The export action creates a new delivery file and keeps the session unchanged.',
        steps: ['Choose the current render', 'Encode 320 kbps MP3', 'Attach the provenance manifest', 'Download the new file'],
        confidence: 0.99,
        requiresConfirmation: true,
      };
    case 'open_controls':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'ready',
        originalInput,
        summary: 'Open the hands-on mixing controls.',
        detail: 'Use the same session and signal chain directly through normal DAW-style controls.',
        steps: ['Open advanced controls', 'Adjust the active processing chain manually'],
        confidence: 0.99,
        requiresConfirmation: false,
      };
    case 'record':
      return {
        id: commandId(kind, originalInput),
        inputMode,
        kind,
        status: 'needs_recording_setup',
        originalInput,
        summary: 'Recording needs an explicit input and take setup first.',
        detail: 'ESL should never start the microphone from a text or voice command without showing the input device, monitoring state, count-in, and take destination.',
        steps: ['Choose the input device', 'Confirm monitoring and count-in', 'Create a non-destructive take lane', 'Start recording after confirmation'],
        confidence: 0.99,
        requiresConfirmation: true,
      };
  }
}

/**
 * Converts text, voice transcripts, or direct-control labels into the same
 * local proposal contract. This function plans only; it never changes audio.
 */
export function interpretStudioCommand(
  input: string,
  context: StudioCommandContext,
  inputMode: StudioCommandInputMode = 'text',
): StudioCommandProposal | null {
  const normalized = normalizedCommand(input);
  if (!normalized) return null;

  let kind: StudioCommandKind = 'unknown';
  if (/^(please )?(undo|revert|go back)\b/.test(normalized)) {
    kind = 'undo';
  } else if (/^(please )?(export|bounce|download)\b/.test(normalized)) {
    kind = /\b(mp3|mpe?g)\b/.test(normalized) ? 'export_mp3' : 'export_wav';
  } else if (/^(please )?(open|show)\b.*\b(controls|mixer|advanced|console)\b/.test(normalized)) {
    kind = 'open_controls';
  } else if (/^(please )?(record|start recording|track)\b/.test(normalized)) {
    kind = 'record';
  } else if (/^(please )?(master|finish|prepare)\b/.test(normalized) || /\bmaster (this|it|the track|the song)\b/.test(normalized)) {
    kind = 'master';
  } else if (
    /^(please )?(mix|automix)\b/.test(normalized) ||
    /\b(?:make|help)\s+(?:the\s+)?vocals?\b.*\b(?:sit|clear|present|loud|forward)\b/.test(normalized)
  ) {
    kind = 'mix';
  }

  if (kind === 'unknown') return null;
  if (kind === 'record') return readyProposal(kind, input, context, inputMode);

  const requiresTrack = kind === 'mix' || kind === 'master' || kind === 'export_wav' || kind === 'export_mp3';
  if (requiresTrack && !context.trackName) return needsTrack(kind, input, context, inputMode);

  return readyProposal(kind, input, context, inputMode);
}
