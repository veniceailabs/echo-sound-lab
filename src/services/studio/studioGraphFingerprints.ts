import { HardwareFingerprint, RoomFingerprint } from '../../types/eslStudio';

// Guardrail: These are engineering heuristics for the AI, not certified laboratory measurements.
export const BUILT_IN_MICROPHONES: HardwareFingerprint[] = [
  {
    id: 'mic_akg_c214',
    category: 'microphone',
    displayName: 'AKG C214',
    frequencyBias: 'Significant presence peak around 4.5kHz. Can sound harsh or sibilant on some vocals.',
    noiseProfile: 'Very low self-noise (13dB-A). Good for quiet sources.',
    knownIssues: [
      'High-end lift can exacerbate sibilance',
      'Wide cardioid pattern captures more room reflections than tighter dynamics'
    ],
    recommendedCompensation: [
      'Consider dynamic EQ around 4-6kHz',
      'If room is untreated, move closer to source to increase direct-to-reverberant ratio'
    ],
    confidence: 0.9,
    source: 'built_in',
    isHeuristic: true
  },
  {
    id: 'mic_shure_sm7b',
    category: 'microphone',
    displayName: 'Shure SM7B',
    frequencyBias: 'Flat, smooth mid-range. Rolled off highs. Pronounced proximity effect.',
    noiseProfile: 'Requires high gain. Preamp noise is a common issue if not driven properly.',
    knownIssues: [
      'Low output sensitivity (-59 dBV/Pa)',
      'Can sound muddy if singer is too close (proximity effect)'
    ],
    recommendedCompensation: [
      'Ensure preamp has at least 60dB of clean gain, or use an inline lifter (e.g., Cloudlifter)',
      'Apply high-pass filter to manage proximity muddiness'
    ],
    confidence: 0.95,
    source: 'built_in',
    isHeuristic: true
  },
  {
    id: 'mic_neumann_u87',
    category: 'microphone',
    displayName: 'Neumann U87',
    frequencyBias: 'Classic mid-forward bite. Slight lift around 5-10kHz.',
    noiseProfile: 'Low self-noise, handles high SPL well.',
    knownIssues: [
      'Extremely detailed, will ruthlessly expose a bad room'
    ],
    recommendedCompensation: [
      'Room treatment is critical',
      'Watch for plosives; use a high-quality pop filter'
    ],
    confidence: 0.9,
    source: 'built_in',
    isHeuristic: true
  }
];

export const BUILT_IN_INTERFACES: HardwareFingerprint[] = [
  {
    id: 'int_scarlett_2i2',
    category: 'interface',
    displayName: 'Focusrite Scarlett 2i2',
    frequencyBias: 'Generally flat, transparent preamps. Air mode (if engaged) adds high-frequency shelf.',
    noiseProfile: 'EIN around -128dBu. Decent, but may struggle silently driving gain-hungry mics.',
    knownIssues: [
      'Limited headroom if source is extremely loud',
      'Headphone amp may struggle to drive high-impedance headphones (e.g., 250 ohm+)'
    ],
    recommendedCompensation: [
      'Keep tracking peaks around -12dBFS to avoid converter clipping',
      'If using SM7B, verify clean gain levels'
    ],
    confidence: 0.85,
    source: 'built_in',
    isHeuristic: true
  }
];

export const BUILT_IN_HEADPHONES: HardwareFingerprint[] = [
  {
    id: 'hp_dt990_pro',
    category: 'headphones',
    displayName: 'Beyerdynamic DT 990 Pro',
    frequencyBias: 'V-shaped. Significant treble peak (Mount Beyer) around 8-10kHz. Extended, slightly elevated sub-bass.',
    noiseProfile: 'Open-back design leaks sound and lets room noise in.',
    knownIssues: [
      'Mixes may translate dull or muddy if engineer compensates for the bright treble and scooped mids',
      'Bleed during vocal tracking (open-back)'
    ],
    recommendedCompensation: [
      'Be cautious of over-de-essing; it sounds harsher in these than on standard speakers',
      'Do not track vocals with these (use closed-back)'
    ],
    confidence: 0.9,
    source: 'built_in',
    isHeuristic: true
  }
];

export const BUILT_IN_ROOMS: RoomFingerprint[] = [
  {
    id: 'room_untreated',
    displayName: 'Untreated Bedroom',
    reflectionRisk: 'high',
    knownIssues: [
      'Comb filtering from early reflections (walls, desk)',
      'Low-end buildup and room modes (standing waves)',
      'Flutter echo'
    ],
    recommendedSetupMoves: [
      'Use dynamic microphone if possible',
      'Place thick blankets behind the vocalist',
      'Sing close to the mic to maximize direct signal'
    ],
    confidence: 0.85,
    source: 'built_in',
    isHeuristic: true
  },
  {
    id: 'room_semi_treated',
    displayName: 'Semi-Treated Room',
    reflectionRisk: 'medium',
    knownIssues: [
      'Highs may be deadened, but low-end modes likely persist',
      'Desk reflections may still cause phase issues'
    ],
    recommendedSetupMoves: [
      'Keep mic away from corners and the direct center of the room'
    ],
    confidence: 0.8,
    source: 'built_in',
    isHeuristic: true
  },
  {
    id: 'room_treated',
    displayName: 'Treated Studio',
    reflectionRisk: 'low',
    knownIssues: [
      'Generally balanced, though absolute flatness is rare'
    ],
    recommendedSetupMoves: [
      'Utilize omni or figure-8 patterns freely'
    ],
    confidence: 0.9,
    source: 'built_in',
    isHeuristic: true
  }
];
