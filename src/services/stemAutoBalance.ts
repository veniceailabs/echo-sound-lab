/**
 * Automatic vocal-vs-beat balance for the stem workspace.
 *
 * Same rule the offline mix engine uses: the vocal bed sits `targetLeadLu` LU below the instrumental,
 * measured as gated programme loudness (so silence between phrases does not drag a vocal down).
 * Only the louder side is turned down, so no fader needs to go past unity; the master stage restores level.
 */
export interface BalanceStemInput {
  id: string;
  name: string;
  channels: Float32Array[];
  sampleRate: number;
}

export interface BalanceResult {
  gains: Record<string, number>; // linear, 1 = unity
  vocalIds: string[];
  beatIds: string[];
  vocalLufs: number | null;
  beatLufs: number | null;
  vocalMoveDb: number;
  beatMoveDb: number;
  note: string;
}

const VOCAL_NAME = /vocal|vox|lead|verse|hook|chorus|adlib|ad-lib|rap|sing|\bbv\b|backing|double|harmon/i;
const LUFS_FROM_MS_OFFSET_DB = 0.691 - 0.0; // power -> LUFS-ish; the constant cancels in the vocal-vs-beat difference

export function isVocalStemName(name: string): boolean {
  return VOCAL_NAME.test(name);
}

/** Gated mean-square power (linear) of a stem: 400 ms blocks, -70 abs gate, -10 dB relative gate. */
export function gatedPower(channels: Float32Array[], sampleRate: number): number {
  const frames = channels[0]?.length ?? 0;
  const block = Math.max(1, Math.round(0.4 * sampleRate));
  const hop = Math.max(1, Math.round(0.1 * sampleRate));
  const powers: number[] = [];
  for (let start = 0; start + block <= frames; start += hop) {
    let sum = 0;
    for (const data of channels) {
      for (let i = start; i < start + block; i++) sum += data[i] * data[i];
    }
    powers.push(sum / (block * channels.length));
  }
  const absGate = Math.pow(10, -70 / 10);
  const above = powers.filter((p) => p > absGate);
  if (above.length === 0) return 0;
  const meanAbove = above.reduce((a, b) => a + b, 0) / above.length;
  const relGate = meanAbove * Math.pow(10, -10 / 10);
  const kept = above.filter((p) => p >= relGate);
  return kept.length > 0 ? kept.reduce((a, b) => a + b, 0) / kept.length : 0;
}

const toDb = (power: number) => (power > 0 ? 10 * Math.log10(power) + LUFS_FROM_MS_OFFSET_DB : -Infinity);

export function computeAutoBalance(stems: BalanceStemInput[], targetLeadLu = -8, maxMoveDb = 18): BalanceResult {
  const gains: Record<string, number> = {};
  const vocalIds: string[] = [];
  const beatIds: string[] = [];
  let vocalPower = 0;
  let beatPower = 0;
  for (const stem of stems) {
    gains[stem.id] = 1;
    const power = gatedPower(stem.channels, stem.sampleRate);
    if (isVocalStemName(stem.name)) {
      vocalIds.push(stem.id);
      vocalPower += power;
    } else {
      beatIds.push(stem.id);
      beatPower += power;
    }
  }

  const vocalLufs = vocalPower > 0 ? toDb(vocalPower) : null;
  const beatLufs = beatPower > 0 ? toDb(beatPower) : null;
  if (vocalLufs === null || beatLufs === null) {
    return {
      gains, vocalIds, beatIds, vocalLufs, beatLufs, vocalMoveDb: 0, beatMoveDb: 0,
      note: vocalIds.length === 0
        ? 'We could not find a vocal. Put the word "vocal" in your vocal file name, or record one here.'
        : 'We could not find a beat, so we left the levels as they are.',
    };
  }

  const neededDb = Math.max(-maxMoveDb, Math.min(maxMoveDb, (beatLufs + targetLeadLu) - vocalLufs));
  let vocalMoveDb = 0;
  let beatMoveDb = 0;
  if (neededDb > 0) {
    beatMoveDb = -neededDb; // vocal is too quiet: bring the beat down
  } else {
    vocalMoveDb = neededDb; // vocal is too hot: bring the vocal down
  }
  for (const id of vocalIds) gains[id] = Math.pow(10, vocalMoveDb / 20);
  for (const id of beatIds) gains[id] = Math.pow(10, beatMoveDb / 20);
  return {
    gains, vocalIds, beatIds, vocalLufs, beatLufs, vocalMoveDb, beatMoveDb,
    note: Math.abs(neededDb) < 0.3
      ? 'Your vocal and beat were already well balanced.'
      : 'We set your vocal against the beat.',
  };
}
