/**
 * POST /api/proxy/mixing/process
 *
 * Sends a mix session ({ session, mix_state, request_text }) to the hosted
 * engine (POST /mix in backend/mastering_api.py) and returns the mix as a URL.
 *
 * Without PYTHON_BACKEND_URL it answers 503 configured:false. It used to spawn
 * python3 inside the function and import a module that does not exist, so every
 * call crashed. The engine's /mix is still a placeholder that renders nothing,
 * so an answer with no audio is reported as an error, never as a finished mix.
 */

import { handleOptions, readJsonBody, sendJson } from '../../_lib/http.js';
import {
  allowRequest,
  callEngine,
  decodeAudioField,
  requireDsp,
  sendAudioResult,
  sendEngineFailure,
} from '../../_lib/dsp-forward.js';

export const config = { api: { bodyParser: false } };

const PLAYABLE_URL = /^(https:\/\/|data:audio\/)/i;

export default async function handler(req, res) {
  if (handleOptions(req, res)) return undefined;
  try {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    const apiUrl = requireDsp(res, 'mixing');
    if (!apiUrl) return undefined;
    if (!allowRequest(req, res, 'dsp:mixing')) return undefined;

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: 'Send the mix session as JSON.' });
    }
    if (!body?.session || !Array.isArray(body.session.channels) || body.session.channels.length === 0) {
      return sendJson(res, 400, { error: 'A mix session with at least one channel is required.' });
    }

    const result = await callEngine(
      `${apiUrl}/mix`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      'mixing',
    );
    if (!result.ok) return sendEngineFailure(res, result);

    const { payload } = result;
    const extras = { metadata: payload.metadata ?? null };

    if (typeof payload.downloadUrl === 'string' && PLAYABLE_URL.test(payload.downloadUrl)) {
      return sendJson(res, 200, { status: 'success', downloadUrl: payload.downloadUrl, ...extras });
    }

    const audio = decodeAudioField(payload.audio_base64);
    if (audio) return sendAudioResult(res, audio, extras);

    return sendJson(res, 502, {
      error: 'The mixing server answered but sent back no audio, so there is no mix to play yet.',
      configured: true,
    });
  } catch (error) {
    return sendJson(res, 500, { error: error instanceof Error ? error.message : 'Mixing request failed' });
  }
}
