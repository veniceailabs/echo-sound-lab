/**
 * A blind listening test between two versions of a song. Each round hides which version is A and which is B
 * (a fresh coin toss every round), both play at the same loudness, and you pick the one you like. At the end it
 * shows how often you picked each, and whether that could still be luck.
 *
 * This is how a mix choice gets settled: measurements find faults, ears decide what sounds better.
 */

export interface BlindRound {
  /** Which version (0 or 1) plays as A this round. B is the other one. */
  aIs: 0 | 1;
  /** What you picked, once you have. */
  pick?: 'A' | 'B';
}

/** A fair coin from the browser's secure random source, or Math.random where there is none. */
export function fairCoin(): 0 | 1 {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) {
    const b = new Uint8Array(1);
    c.getRandomValues(b);
    return (b[0] & 1) as 0 | 1;
  }
  return Math.random() < 0.5 ? 0 : 1;
}

export const newRound = (coin: () => 0 | 1 = fairCoin): BlindRound => ({ aIs: coin() });

/** The version you picked in a round (0 or 1), or null before you pick. */
export const pickedVersion = (round: BlindRound): 0 | 1 | null =>
  round.pick === undefined ? null : round.pick === 'A' ? round.aIs : ((1 - round.aIs) as 0 | 1);

/** How many times each version was picked. */
export function tally(rounds: BlindRound[]): [number, number] {
  const t: [number, number] = [0, 0];
  for (const r of rounds) {
    const v = pickedVersion(r);
    if (v !== null) t[v] += 1;
  }
  return t;
}

/** The chance of a fair coin landing the same way at least `k` times in `n` tosses. */
export function chanceOfAtLeast(k: number, n: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  let p = 0;
  let c = 1; // n choose i, built up as i grows
  for (let i = 0; i <= n; i++) {
    if (i >= k) p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return p / 2 ** n;
}

/** Below this chance, a lean toward one version is called clear rather than possibly luck. */
export const CLEAR_CHANCE = 0.05;

export interface BlindVerdict {
  /** The version picked more often, or null for an even split. */
  winner: 0 | 1 | null;
  picks: [number, number];
  /** The chance that picking at random would lean this far toward one side. */
  chance: number;
  clear: boolean;
  title: string;
  detail: string;
}

export function blindVerdict(rounds: BlindRound[], labels: [string, string]): BlindVerdict {
  const picks = tally(rounds);
  const n = picks[0] + picks[1];
  const winner = picks[0] === picks[1] ? null : picks[0] > picks[1] ? 0 : 1;
  if (winner === null) {
    return {
      winner, picks, chance: 1, clear: false,
      title: 'Too close to call',
      detail: `You picked each one ${picks[0]} times. If you cannot hear a difference, either one is fine.`,
    };
  }
  const most = picks[winner];
  // two-sided: leaning this far toward either version
  const chance = Math.min(1, 2 * chanceOfAtLeast(most, n));
  const clear = chance < CLEAR_CHANCE;
  return {
    winner, picks, chance, clear,
    title: `${labels[winner]} won ${most} of ${n} rounds`,
    detail: clear
      ? 'That is a clear choice. Picking at random would land this way less than 1 time in 20.'
      : 'That could still be luck. A few more rounds will tell.',
  };
}

/**
 * Rounds in a test. Six is the fewest where picking one version every time comes out clear (6 of 6 happens by luck 1 time
 * in 32, either way); a test can be stretched by four more rounds when it is not clear yet.
 */
export const BLIND_ROUNDS = 6;
export const BLIND_MORE_ROUNDS = 4;
