/**
 * POST /api/proxy/vocal-enhancement/process
 *
 * Sends one uploaded vocal to the hosted engine's vocal chain (POST
 * /enhance-vocal in backend/mastering_api.py) and returns the enhanced file as
 * a data URL, with the engine's analysis as metadata.
 *
 * Form fields: audio (or vocal) file, optional reference file, voice_type,
 * gender, intensity. Without PYTHON_BACKEND_URL it answers 503 configured:false.
 * Batch processing already called this path; before this file it was a 404.
 */

import { handleOptions, sendJson } from '../../_lib/http.js';
import { handleAudioUploadJob } from '../../_lib/dsp-forward.js';

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return undefined;
  try {
    return await handleAudioUploadJob(req, res, {
      label: 'vocal enhancement',
      routeKey: 'dsp:vocal-enhancement',
      enginePath: '/enhance-vocal',
      fileFields: ['audio', 'vocal'],
      fields: [
        { to: 'voice_type', from: ['voice_type', 'voiceType'] },
        { to: 'gender', from: ['gender'] },
        { to: 'intensity', from: ['intensity'] },
      ],
      extras: (payload) => ({ metadata: payload.analysis ?? null }),
    });
  } catch (error) {
    return sendJson(res, 500, { error: error instanceof Error ? error.message : 'Vocal enhancement request failed' });
  }
}
