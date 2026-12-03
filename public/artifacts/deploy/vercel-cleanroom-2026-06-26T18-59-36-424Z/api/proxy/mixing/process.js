/**
 * Echo Sound Lab — Public mixing proxy
 *
 * Accepts a session payload plus explicit mix state and forwards the job to the
 * live core backend. This keeps the public storefront off the legacy local
 * Python placeholder path.
 */

import { sendJson, readJsonBody } from '../../_lib/http.js';
import { buildWorkspaceDeliveryPlan, stageWorkspaceDelivery } from '../../_lib/workspace-delivery.js';

const CORE_API_BASE = (
  process.env.CORE_API_URL ||
  process.env.NEXT_PUBLIC_CORE_API_URL ||
  process.env.VITE_CORE_API_URL ||
  ''
).trim().replace(/\/$/, '');

function parseMixState(rawValue, fallback = {}) {
  if (!rawValue) return fallback;
  if (typeof rawValue === 'object') return rawValue;
  if (typeof rawValue !== 'string') return fallback;
  try {
    return JSON.parse(rawValue);
  } catch {
    return fallback;
  }
}

async function forwardToCore(payload) {
  if (!CORE_API_BASE) {
    throw new Error('CORE_API_URL is not configured');
  }

  const response = await fetch(`${CORE_API_BASE}/api/v1/process/master`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    throw new Error(parsed?.detail || parsed?.error || text || `Upstream failed with ${response.status}`);
  }

  return parsed ?? {};
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  try {
    const body = await readJsonBody(req);
    const session = body.session || {};
    const mixState = parseMixState(body.mix_state || session.mix_state, {
      vocals: { volume_db: 0, pan: 0, mute: false, solo: false },
      drums: { volume_db: 0, pan: 0, mute: false, solo: false },
      bass: { volume_db: 0, pan: 0, mute: false, solo: false },
      other: { volume_db: 0, pan: 0, mute: false, solo: false },
    });
    const sourceUrl = session.source_url || session.sourceUrl || body.source_url || body.sourceUrl;
    const filePath = session.file_path || session.filePath || body.file_path || body.filePath;

    if (!sourceUrl && !filePath) {
      return sendJson(res, 400, {
        error: 'mixing/process requires source_url or file_path to process a real mix',
      });
    }

    const upstream = await forwardToCore({
      source_url: sourceUrl,
      file_path: filePath,
      target_profile: body.target_profile || session.target_profile || {},
      mix_state: mixState,
      profile_name: body.profile_name || session.profile_name || 'mixed_by_ali_crisp',
      auto_apply: true,
      override_bounds: false,
      client_uuid: body.client_uuid || session.client_uuid || session.clientUuid,
      job_id: body.job_id || session.job_id || session.id,
      premaster_approved: Boolean(body.premaster_approved),
      premaster_checkpoint_id: body.premaster_checkpoint_id || undefined,
      premaster_approved_at: body.premaster_approved_at || undefined,
      premaster_snapshot: body.premaster_snapshot || {},
    });

    const jobId = upstream.job_id || body.job_id || session.job_id || session.id || 'job';
    const clientUuid = upstream.client_uuid || body.client_uuid || session.client_uuid || session.clientUuid || 'client-main';
    const archivePath = upstream.workspace_archive_path || upstream.output_path || upstream.download_path || null;
    const workspaceSandboxDelivery = await stageWorkspaceDelivery(
      buildWorkspaceDeliveryPlan({
        jobId,
        clientUuid,
        archivePath,
      })
    );

    return sendJson(res, 200, {
      ...upstream,
      session: session.name || session.id || null,
      mix_state: mixState,
      downloadUrl: upstream.downloadUrl || `/api/proxy/core/api/v1/process/download/${encodeURIComponent(jobId)}`,
      workspace_sandbox_delivery: workspaceSandboxDelivery,
    });
  } catch (error) {
    console.error('Mixing proxy error:', error);
    return sendJson(res, 500, {
      error: 'Mixing failed',
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
