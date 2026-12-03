import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APL_ACTION_TYPES } from '../echo-sound-lab/apl/proposal-engine';

/**
 * Engine/UI action coverage gate.
 *
 * The bug this prevents: `APLProposal['action']['type']` once listed 13 actions
 * while `applyProposalToState` implemented 33. `TimelineWorkspace` derived its
 * dispatchable set with `Extract<>`, which silently drops names absent from the
 * source union — so trim, slip, crossfade, clip gain, comping, markers, MIDI
 * editing and automation-mode were erased from the type with no error, and the
 * corresponding reducer cases were unreachable to the type checker.
 *
 * These tests read the reducer's actual `case` labels out of the source and
 * require an exact bijection with the canonical union in both directions.
 */

const REDUCER_PATH = resolve(__dirname, '../services/deterministicReplayService.ts');

function reducerCaseLabels(): string[] {
  const source = readFileSync(REDUCER_PATH, 'utf8');

  // Isolate applyProposalToState so unrelated switches elsewhere in the file
  // cannot mask a genuinely missing case.
  const start = source.indexOf('function applyProposalToState');
  expect(start, 'applyProposalToState not found in deterministicReplayService').toBeGreaterThan(-1);
  const end = source.indexOf('\nfunction ', start + 1);
  const body = source.slice(start, end === -1 ? source.length : end);

  const labels = [...body.matchAll(/case\s+'([A-Z_]+)'\s*:/g)].map((m) => m[1]);
  return [...new Set(labels)];
}

describe('APL action type coverage', () => {
  it('every canonical action type is implemented by the replay reducer', () => {
    const implemented = new Set(reducerCaseLabels());
    const missing = APL_ACTION_TYPES.filter((t) => !implemented.has(t));

    expect(
      missing,
      `Declared in APL_ACTION_TYPES but not handled by applyProposalToState. ` +
        `A UI control dispatching these would be a false affordance: ${missing.join(', ')}`,
    ).toEqual([]);
  });

  it('every reducer case is declared in the canonical action type union', () => {
    const declared = new Set<string>(APL_ACTION_TYPES);
    const undeclared = reducerCaseLabels().filter((t) => !declared.has(t));

    expect(
      undeclared,
      `Handled by applyProposalToState but absent from APL_ACTION_TYPES. These cases ` +
        `are unreachable to the type checker and cannot be dispatched: ${undeclared.join(', ')}`,
    ).toEqual([]);
  });

  it('the canonical union contains no duplicates', () => {
    expect(new Set(APL_ACTION_TYPES).size).toBe(APL_ACTION_TYPES.length);
  });

  it('covers the editing operations a professional DAW workflow requires', () => {
    // Regression guard naming the specific operations that were erased.
    const required = [
      'TRIM_REGION',
      'SLIP_REGION',
      'APPLY_CROSSFADE',
      'SET_REGION_GAIN',
      'CREATE_COMP_LANE',
      'SET_COMP_LANE_ACTIVE',
      'COLLAPSE_COMP_LANE_TO_ACTIVE',
      'SET_AUTOMATION_MODE',
      'SET_TRACK_SEND',
      'ADD_MARKER',
    ] as const;

    const implemented = new Set(reducerCaseLabels());
    for (const op of required) {
      expect(APL_ACTION_TYPES).toContain(op);
      expect(implemented.has(op), `${op} must be implemented by the engine`).toBe(true);
    }
  });
});
