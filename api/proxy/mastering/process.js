/**
 * POST /api/proxy/mastering/process
 *
 * Sends one uploaded track to the hosted mastering engine (POST /master in
 * backend/mastering_api.py) and returns the mastered file as a data URL.
 *
 * Form fields: audio (or vocal) file, optional reference file, genre, style,
 * target_loudness (or targetLoudness / targetLufs, in LUFS).
 *
 * Without PYTHON_BACKEND_URL it answers 503 configured:false. It used to spawn
 * python3 inside the function and import a module that does not exist, so every
 * call crashed before doing anything.
 */

import { handleOptions, sendJson } from '../../_lib/http.js';
import { handleAudioUploadJob } from '../../_lib/dsp-forward.js';

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (handleOptions(req, res)) return undefined;
  try {
    return await handleAudioUploadJob(req, res, {
      label: 'mastering',
      routeKey: 'dsp:mastering',
      enginePath: '/master',
      fileFields: ['audio', 'vocal'],
      fields: [
        { to: 'genre', from: ['genre'] },
        { to: 'style', from: ['style'] },
        { to: 'target_loudness', from: ['target_loudness', 'targetLoudness', 'targetLufs'], number: { min: -30, max: 0 } },
      ],
      extras: (payload) => ({ metadata: payload.metadata ?? null }),
    });
  } catch (error) {
    return sendJson(res, 500, { error: error instanceof Error ? error.message : 'Mastering request failed' });
  }
}
