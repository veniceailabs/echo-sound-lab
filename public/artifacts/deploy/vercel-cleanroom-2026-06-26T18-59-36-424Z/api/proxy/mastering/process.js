/**
 * Echo Sound Lab — Public mastering proxy
 *
 * Accepts browser uploads from the storefront, stores the uploaded asset in a
 * temporary object store location, then forwards a job-backed mastering request
 * to the live core backend.
 */

import { tmpdir } from 'os';
import { join } from 'path';
import { writeFileSync, unlinkSync } from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { supabase } from '../../_lib/supabase.js';
import { parseMultipartForm, readJsonBody, sendJson } from '../../_lib/http.js';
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

function normalizeFields(fields) {
  return {
    genre: fields.genre || 'default',
    style: fields.style || 'balanced',
    targetLoudness: Number(fields.targetLoudness ?? fields.target_loudness ?? -14),
    profile_name: fields.profile_name || 'mixed_by_ali_crisp',
    client_uuid: fields.client_uuid || undefined,
    job_id: fields.job_id || undefined,
    premaster_approved: String(fields.premaster_approved || '').toLowerCase() === 'true',
    premaster_checkpoint_id: fields.premaster_checkpoint_id || undefined,
    premaster_approved_at: fields.premaster_approved_at || undefined,
  };
}

async function uploadBufferToPublicUrl(jobId, fileBuffer, filename, contentType = 'audio/wav') {
  const objectPath = `public-ingest/${jobId}/${filename}`;
  const { error } = await supabase.storage.from('audio-files').upload(objectPath, fileBuffer, {
    contentType,
    upsert: true,
  });
  if (error) {
    throw error;
  }
  const { data } = supabase.storage.from('audio-files').getPublicUrl(objectPath);
  return data.publicUrl;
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

  const tempDir = tmpdir();
  const requestId = uuidv4();
  const localFiles = [];

  try {
    let fields = {};
    let files = [];

    if ((req.headers['content-type'] || '').includes('multipart/form-data')) {
      const parsed = await parseMultipartForm(req);
      fields = parsed.fields || {};
      files = parsed.files || [];
    } else {
      const body = await readJsonBody(req);
      fields = body || {};
    }

    const normalized = normalizeFields(fields);
    const mixState = parseMixState(fields.mix_state, {
      vocals: { volume_db: 0, pan: 0, mute: false, solo: false },
      drums: { volume_db: 0, pan: 0, mute: false, solo: false },
      bass: { volume_db: 0, pan: 0, mute: false, solo: false },
      other: { volume_db: 0, pan: 0, mute: false, solo: false },
    });

    const vocalFile = files.find((file) => ['vocal', 'audio', 'file'].includes(file.fieldName));
    const referenceFile = files.find((file) => file.fieldName === 'reference');
    let sourceUrl = fields.source_url || fields.sourceUrl || '';

    if (!sourceUrl && vocalFile?.buffer?.length) {
      const ext = (vocalFile.filename || 'vocal.wav').split('.').pop() || 'wav';
      const tempPath = join(tempDir, `${requestId}-vocal.${ext}`);
      writeFileSync(tempPath, vocalFile.buffer);
      localFiles.push(tempPath);
      sourceUrl = await uploadBufferToPublicUrl(
        requestId,
        vocalFile.buffer,
        `${requestId}-vocal.${ext}`,
        vocalFile.contentType || 'audio/wav',
      );
    }

    if (!sourceUrl) {
      return sendJson(res, 400, { error: 'Vocal file or source_url is required' });
    }

    const targetProfile = {
      genre: normalized.genre,
      style: normalized.style,
      target_lufs: normalized.targetLoudness,
      reference_url: referenceFile?.buffer?.length
        ? await uploadBufferToPublicUrl(
            `${requestId}-reference`,
            referenceFile.buffer,
            referenceFile.filename || `${requestId}-reference.wav`,
            referenceFile.contentType || 'audio/wav',
          )
        : fields.reference_url || fields.referenceUrl || undefined,
    };

    const corePayload = {
      source_url: sourceUrl,
      target_profile: targetProfile,
      mix_state: mixState,
      profile_name: normalized.profile_name,
      auto_apply: true,
      override_bounds: false,
      client_uuid: normalized.client_uuid,
      job_id: normalized.job_id || requestId,
      premaster_approved: normalized.premaster_approved,
      premaster_checkpoint_id: normalized.premaster_checkpoint_id,
      premaster_approved_at: normalized.premaster_approved_at,
      premaster_snapshot: parseMixState(fields.premaster_snapshot, {}),
    };

    const upstream = await forwardToCore(corePayload);
    const jobId = upstream.job_id || corePayload.job_id;
    const clientUuid = upstream.client_uuid || normalized.client_uuid || 'client-main';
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
      job_id: jobId,
      downloadUrl: upstream.downloadUrl || `/api/proxy/core/api/v1/process/download/${encodeURIComponent(jobId)}`,
      source_url: sourceUrl,
      mix_state: mixState,
      workspace_sandbox_delivery: workspaceSandboxDelivery,
    });
  } catch (error) {
    console.error('Mastering proxy error:', error);
    return sendJson(res, 500, {
      error: 'Mastering failed',
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    for (const filePath of localFiles) {
      try {
        unlinkSync(filePath);
      } catch {}
    }
  }
}
