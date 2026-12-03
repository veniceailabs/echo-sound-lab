import { describe, expect, test } from 'vitest';
import { interpretStudioCommand } from '../services/studioCommandInterpreter';

const activeContext = {
  trackName: 'dontHoldback',
  hasReference: true,
};

describe('interpretStudioCommand', () => {
  test('turns a conversational vocal request into a confirmation-gated mix proposal', () => {
    const proposal = interpretStudioCommand('Make the vocals sit above the beat without getting harsh', activeContext);

    expect(proposal?.kind).toBe('mix');
    expect(proposal?.status).toBe('ready');
    expect(proposal?.requiresConfirmation).toBe(true);
    expect(proposal?.summary).toContain('dontHoldback');
  });

  test('uses the same proposal contract for voice transcripts', () => {
    const proposal = interpretStudioCommand('Master it for streaming', activeContext, 'voice');

    expect(proposal?.kind).toBe('master');
    expect(proposal?.inputMode).toBe('voice');
    expect(proposal?.detail).toContain('reference');
  });

  test('does not plan a mix or export when no active track exists', () => {
    const proposal = interpretStudioCommand('Export a WAV', {});

    expect(proposal?.kind).toBe('export_wav');
    expect(proposal?.status).toBe('needs_track');
  });

  test('keeps undo and manual controls as explicit local actions', () => {
    expect(interpretStudioCommand('Undo the last change', activeContext)?.kind).toBe('undo');
    expect(interpretStudioCommand('Open the advanced mixer controls', activeContext)?.kind).toBe('open_controls');
  });

  test('does not mistake normal questions for destructive production commands', () => {
    expect(interpretStudioCommand('How do I master a song?', activeContext)).toBeNull();
  });
});
