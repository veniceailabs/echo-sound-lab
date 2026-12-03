/**
 * Reads an answer from the server audio routes (/api/proxy/mastering/process,
 * /api/proxy/mixing/process, /api/proxy/vocal-enhancement/process).
 *
 * Those routes answer 503 configured:false when no audio server is set up, a
 * plain error with the reason when a job fails, and a downloadUrl only when
 * audio really came back. This turns each case into one result with a message
 * people can act on, instead of an alert with the HTTP status text.
 */

export type ServerAudioResult =
  | { ok: true; downloadUrl: string; metadata: unknown }
  | { ok: false; browserOnly: boolean; message: string };

const PLAYABLE_URL = /^(https:\/\/|data:audio\/)/i;

export async function readServerAudioResult(response: Response, label: string): Promise<ServerAudioResult> {
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (response.status === 503 && payload?.configured === false) {
      return {
        ok: false,
        browserOnly: true,
        message: `Server ${label} is not set up yet. Use the in-browser tools for now.`,
      };
    }
    const reason = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : `The server answered ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`;
    return { ok: false, browserOnly: false, message: reason };
  }

  if (typeof payload?.downloadUrl !== 'string' || !PLAYABLE_URL.test(payload.downloadUrl)) {
    return {
      ok: false,
      browserOnly: false,
      message: `The ${label} finished without a file to play or download.`,
    };
  }

  return { ok: true, downloadUrl: payload.downloadUrl, metadata: payload.metadata ?? null };
}

/** For a fetch that never got an answer (offline, blocked, aborted). */
export function describeServerAudioNetworkError(error: unknown, label: string): string {
  const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
  return `Could not reach the ${label} server${detail}. Check your connection and try again.`;
}
