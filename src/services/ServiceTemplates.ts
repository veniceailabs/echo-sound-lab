import {
  buildAplProposalsFromActions,
  BuildAplProposalOptions,
  GeneratedAPLAction,
  APLProposal,
} from '../echo-sound-lab/apl/proposal-engine';

export interface ServiceTemplate {
  templateId: 'podcast-cleanup' | 'pro-vocal-polish' | 'master-fast' | 'master-loud';
  name: string;
  category: 'Podcast' | 'Music Vocal' | 'Mastering';
  summary: string;
  actions: GeneratedAPLAction[];
}

/**
 * Inserts the Master recipes add. Their presence tells the export stage to finish the song with the warm
 * recipe (src/services/dsp/warmFinish.ts), which carries the glue and the tone: bass kept out of the glue's
 * trigger and true-peak limiting cannot be done with these Web Audio inserts, so they are added at neutral
 * settings and stay in the rack as handles anyone can turn up.
 */
export const MASTER_RECIPE_INSERT_IDS = ['tpl-master-glue', 'tpl-master-multiband'] as const;

const BASE_TEMPLATE_REGISTRY: ServiceTemplate[] = [
  {
    templateId: 'podcast-cleanup',
    name: 'Podcast Cleanup',
    category: 'Podcast',
    summary: 'Gate, focus vocal body, smooth leveling, and brickwall safety for spoken voice.',
    actions: [
      {
        type: 'ADD_PLUGIN',
        description: 'Insert vocal gate',
        parameters: {
          manifestId: 'echo.vocal.gate',
          instanceId: 'tpl-podcast-gate',
          parameters: {
            threshold: -52,
            release: 0.45,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert podcast proximity EQ',
        parameters: {
          manifestId: 'echo.vocal.eq.proximity',
          instanceId: 'tpl-podcast-proximity',
          parameters: {
            freq: 120,
            boost: 2.5,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert opto vocal leveling',
        parameters: {
          manifestId: 'echo.vocal.comp.opto',
          instanceId: 'tpl-podcast-opto',
          parameters: {
            peakReduction: -14,
            makeup: 3,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert brick limiter for delivery safety',
        parameters: {
          manifestId: 'echo.master.limiter.brick',
          instanceId: 'tpl-podcast-limiter',
          parameters: {
            ceiling: -1,
            release: 0.12,
          },
        },
      },
      {
        type: 'GAIN_ADJUSTMENT',
        description: 'Lift spoken program into an assertive delivery lane',
        parameters: {
          gainDb: 4.5,
        },
      },
      {
        type: 'NORMALIZATION',
        description: 'Normalize spoken program toward JellyFish-safe headroom',
        parameters: {
          targetLUFS: -14.4,
        },
      },
      {
        type: 'LIMITING',
        description: 'Apply conservative true-peak ceiling for spoken export',
        parameters: {
          threshold: -3.0,
        },
      },
    ],
  },
  {
    templateId: 'pro-vocal-polish',
    name: 'Pro Vocal Polish',
    category: 'Music Vocal',
    summary: 'Subtractive cleanup, de-ess, FET energy, air EQ, and tasteful plate ambience.',
    actions: [
      {
        type: 'ADD_PLUGIN',
        description: 'Insert clean subtractive EQ',
        parameters: {
          manifestId: 'echo.vocal.eq.clean',
          instanceId: 'tpl-vocal-clean',
          parameters: {
            hpf: 85,
            notchFreq: 2400,
            notchCut: -3,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert de-esser',
        parameters: {
          manifestId: 'echo.vocal.deesser',
          instanceId: 'tpl-vocal-deesser',
          parameters: {
            threshold: -24,
            frequency: 7200,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert FET compressor',
        parameters: {
          manifestId: 'echo.vocal.comp.fet',
          instanceId: 'tpl-vocal-fet',
          parameters: {
            threshold: -18,
            ratio: 8,
            attack: 0.004,
            release: 0.1,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert air shelf EQ',
        parameters: {
          manifestId: 'echo.vocal.eq.air',
          instanceId: 'tpl-vocal-air',
          parameters: {
            freq: 12500,
            boost: 3.5,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert plate reverb',
        parameters: {
          manifestId: 'echo.space.reverb.plate',
          instanceId: 'tpl-vocal-plate',
          parameters: {
            decay: 1.7,
            mix: 0.14,
          },
        },
      },
      {
        type: 'GAIN_ADJUSTMENT',
        description: 'Trim vocal print before final loudness targeting',
        parameters: {
          gainDb: -1.5,
        },
      },
      {
        type: 'NORMALIZATION',
        description: 'Normalize vocal print toward JellyFish mastering band',
        parameters: {
          targetLUFS: -14.7,
        },
      },
      {
        type: 'LIMITING',
        description: 'Apply true-peak ceiling for polished vocal delivery',
        parameters: {
          threshold: -3.0,
        },
      },
    ],
  },
  {
    templateId: 'master-fast',
    name: 'Master Fast',
    category: 'Mastering',
    summary: 'Gentle glue, light tonal contour, then a measured loudness target (-13.4 LUFS) and -3 dB ceiling.',
    actions: [
      {
        type: 'ADD_PLUGIN',
        description: 'Insert gentle glue compressor',
        parameters: {
          manifestId: 'echo.bus.glue',
          instanceId: 'tpl-master-glue',
          // Neutral: the glue itself runs at export (about 1.2 dB, slow attack, bass out of the trigger).
          parameters: {
            threshold: 0,
            ratio: 1,
            makeup: 0,
          },
        },
      },
      {
        type: 'ADD_PLUGIN',
        description: 'Insert light tonal contour (more body, softer top)',
        parameters: {
          manifestId: 'echo.master.multiband',
          instanceId: 'tpl-master-multiband',
          // Neutral: the contour runs at export, sized to the song (fuller mids, centre mids for the words,
          // kick thump, softer hats), as approved by ear on the reference mix.
          parameters: {
            lowGain: 0,
            midGain: 0,
            highGain: 0,
          },
        },
      },
      // No clipper / drive / brick-limiter plugins: stacked, they rendered -6 LUFS, crest ~5 dB masters.
      // Loudness and the ceiling are applied once, at export, by a lookahead limiter that keeps dynamics.
      {
        type: 'NORMALIZATION',
        description: 'Normalize master to streaming loudness',
        parameters: {
          targetLUFS: -13.4,
        },
      },
      {
        type: 'LIMITING',
        description: 'Apply -3 dB peak ceiling',
        parameters: {
          threshold: -3.0,
        },
      },
    ],
  },
];

/**
 * Master Loud: same glue/contour/clip chain as Master Fast, but aimed at competitive
 * hip-hop/pop loudness (~-9.5 LUFS) with a streaming-safe -1 dBTP ceiling instead of -3.
 */
function buildMasterLoud(base: ServiceTemplate): ServiceTemplate {
  const actions = base.actions.map((action) => ({ ...action, parameters: { ...action.parameters } }));
  for (const action of actions) {
    const params = action.parameters as Record<string, unknown>;
    if (params.manifestId === 'echo.master.limiter.brick') {
      params.parameters = { ...(params.parameters as Record<string, unknown>), ceiling: -1.0 };
    }
    if (action.type === 'NORMALIZATION') {
      params.targetLUFS = -9.5;
      action.description = 'Normalize master to competitive loudness';
    }
    if (action.type === 'LIMITING') {
      params.threshold = -1.0;
      action.description = 'Apply -1 dBTP true-peak ceiling';
    }
  }
  return {
    ...base,
    templateId: 'master-loud',
    name: 'Master Loud',
    summary: 'Competitive loudness (about -9.5 LUFS) with a -1 dBTP ceiling. Built for rap and pop.',
    actions,
  };
}

const SERVICE_TEMPLATE_REGISTRY: ServiceTemplate[] = [
  ...BASE_TEMPLATE_REGISTRY,
  buildMasterLoud(BASE_TEMPLATE_REGISTRY.find((t) => t.templateId === 'master-fast') as ServiceTemplate),
];

export function listServiceTemplates(): ServiceTemplate[] {
  return SERVICE_TEMPLATE_REGISTRY.map((template) => ({
    ...template,
    actions: template.actions.map((action) => ({
      ...action,
      parameters: { ...action.parameters },
    })),
  }));
}

export function getServiceTemplate(templateId: ServiceTemplate['templateId']): ServiceTemplate | null {
  return listServiceTemplates().find((template) => template.templateId === templateId) || null;
}

export function buildServiceTemplateProposals(
  template: ServiceTemplate,
  options: Omit<BuildAplProposalOptions, 'intent'>
): APLProposal[] {
  return buildAplProposalsFromActions(template.actions, {
    ...options,
    intent: `service-template:${template.templateId}`,
    confidence: options.confidence ?? 0.99,
    generatorId: options.generatorId || `service-template/${template.templateId}`,
  });
}
