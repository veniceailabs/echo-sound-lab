import { BenchmarkEntry } from './benchmarkCorpusRegistry';

export const fixtureCorpus: BenchmarkEntry[] = [
  // 3 Vocals
  {
    filePath: 'datasets/raw/vocals/vocal_female_pop_01.wav',
    source: 'royalty_free_pack',
    licenseType: 'commercial_royalty_free',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'Pop',
    bpm: 120,
    key: 'C Major',
    vocalType: 'Female Lead',
    recordingChain: 'U87 -> Neve 1073'
  },
  {
    filePath: 'datasets/raw/vocals/vocal_male_rap_02.wav',
    source: 'commissioned',
    licenseType: 'esl_owned',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'Hip Hop',
    bpm: 90,
    key: 'G Minor',
    vocalType: 'Male Rap',
    recordingChain: 'SM7B -> Apollo'
  },
  {
    filePath: 'datasets/raw/vocals/vocal_choir_03.wav',
    source: 'public_domain',
    licenseType: 'public_domain',
    usageRights: ['machine_learning'],
    genre: 'Cinematic',
    bpm: 75,
    key: 'A Minor',
    vocalType: 'Choir Ensemble'
  },
  // 3 Beats
  {
    filePath: 'datasets/raw/beats/beat_trap_01.wav',
    source: 'royalty_free_pack',
    licenseType: 'commercial_royalty_free',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'Trap',
    bpm: 140,
    key: 'D Minor',
    instrumentation: ['808', 'Hi-hat', 'Synth']
  },
  {
    filePath: 'datasets/raw/beats/beat_house_02.wav',
    source: 'user_opt_in',
    licenseType: 'opt_in_signed',
    usageRights: ['machine_learning'],
    genre: 'House',
    bpm: 128,
    key: 'F Minor',
    instrumentation: ['Kick', 'Bass', 'Clap']
  },
  {
    filePath: 'datasets/raw/beats/beat_lofi_03.wav',
    source: 'commissioned',
    licenseType: 'esl_owned',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'Lo-Fi',
    bpm: 85,
    key: 'E Major',
    instrumentation: ['Rhodes', 'Vinyl Noise', 'Drums']
  },
  // 3 Full Mixes
  {
    filePath: 'datasets/raw/mixes/mix_rock_01.wav',
    source: 'owned',
    licenseType: 'esl_owned',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'Rock',
    bpm: 160,
    key: 'E Minor',
    instrumentation: ['Guitars', 'Bass', 'Drums', 'Vocals']
  },
  {
    filePath: 'datasets/raw/mixes/mix_rnb_02.wav',
    source: 'royalty_free_pack',
    licenseType: 'commercial_royalty_free',
    usageRights: ['machine_learning', 'commercial_derivative'],
    genre: 'R&B',
    bpm: 95,
    key: 'Db Major',
    instrumentation: ['Vocals', 'Synths', '808']
  },
  {
    // Intentional rejection case for tests (Unclear license)
    filePath: 'datasets/raw/mixes/mix_pop_03.wav',
    source: 'royalty_free_pack',
    licenseType: 'copyrighted_commercial', // Invalid
    usageRights: [], // Missing
    genre: 'Pop',
    bpm: 110,
    key: 'C Minor'
  }
];
