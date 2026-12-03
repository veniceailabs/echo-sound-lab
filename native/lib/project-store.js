// Saving and reopening a project, and surviving a crash.
//
// THREE FAILURE MODES THIS EXISTS TO PREVENT
//
//  1. A save interrupted half-way leaves an unopenable project. Every write is
//     write-to-temporary-then-rename, which is atomic on a POSIX filesystem:
//     a reader sees either the old file or the new one, never a partial one.
//
//  2. A save that succeeds but produces a project that will not reopen. The
//     document is validated and its graph is REBUILT before the file is
//     renamed into place, so a project that cannot be reconstructed is never
//     written over a good one.
//
//  3. Work lost to a crash. Edits are journalled as they happen. A journal
//     that is present at startup means the last session did not close cleanly,
//     and the work since the last save can be replayed.
//
// The project file is the session document from graph-session.js plus a small
// envelope. Audio is referenced, never embedded: a project is a description of
// a mix, not a container for its media.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const S = require(path.join(__dirname, 'graph-session.js'));

const PROJECT_VERSION = 1;
const PROJECT_EXT = '.eslproj';

function fail(message) {
  throw new Error(`project: ${message}`);
}

/** Wrap a session document in a project envelope. */
function createProject(session, { name = 'Untitled', media = {} } = {}) {
  return {
    projectVersion: PROJECT_VERSION,
    name,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    // Media is referenced by path, with a hash so a reopen can tell "moved"
    // from "changed". Embedding audio would make a project file unbounded.
    media,
    session,
  };
}

/**
 * Write a file atomically.
 *
 * The rename is the commit point. Everything before it can fail without
 * touching what is already on disk.
 */
function atomicWrite(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, contents);
    // Force the bytes down before the rename, or a power loss can leave the
    // rename committed and the contents not.
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/**
 * Save a project.
 *
 * The document is rebuilt into a live graph first. A project that cannot be
 * reconstructed is not a project, and writing one over a working file would
 * turn a bad edit into lost work.
 */
function save(file, project, { verify = true } = {}) {
  if (project.projectVersion !== PROJECT_VERSION) fail('unknown project version');
  S.validate(project.session);

  if (verify) {
    try {
      S.buildGraph(project.session);
    } catch (err) {
      fail(`refusing to save a project that cannot be reopened: ${err.message}`);
    }
  }

  project.modifiedAt = new Date().toISOString();
  atomicWrite(file, JSON.stringify(project, null, 2));
  return file;
}

/** Open a project. Throws with a reason rather than returning something broken. */
function open(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    fail(err.code === 'ENOENT' ? `no such project: ${file}` : `cannot read ${file}: ${err.message}`);
  }
  let project;
  try {
    project = JSON.parse(raw);
  } catch (err) {
    fail(`project file is not valid JSON: ${err.message}`);
  }
  if (project.projectVersion !== PROJECT_VERSION) {
    fail(`unsupported project version ${project.projectVersion}; this build reads ${PROJECT_VERSION}`);
  }
  S.validate(project.session);
  return project;
}

/** Hash a media file, so a reopen can tell "moved" from "edited". */
function hashMedia(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

/**
 * Check every referenced media file before the graph is built.
 *
 * Reported rather than thrown: a project whose audio has moved should still
 * open, with the missing files named.
 */
function checkMedia(project) {
  const missing = [];
  const changed = [];
  for (const [id, ref] of Object.entries(project.media || {})) {
    if (!ref.path || !fs.existsSync(ref.path)) {
      missing.push({ id, path: ref.path || null });
      continue;
    }
    if (ref.sha256) {
      const now = hashMedia(ref.path);
      if (now !== ref.sha256) changed.push({ id, path: ref.path });
    }
  }
  return { missing, changed, ok: missing.length === 0 };
}

// ── crash recovery ──────────────────────────────────────────────────────────
//
// A journal is a sidecar file holding the project as it stands, rewritten on
// every edit. It is deliberately NOT the project file: overwriting the saved
// project on every keystroke would destroy the user's last deliberate save.

function journalPath(file) {
  return `${file}.journal`;
}

/** Record the working state. Cheap enough to call on every edit. */
function journal(file, project) {
  atomicWrite(journalPath(file), JSON.stringify({
    journalVersion: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    project,
  }));
}

/** Remove the journal. Called after a clean save, and only then. */
function clearJournal(file) {
  try {
    fs.unlinkSync(journalPath(file));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/**
 * Is there unsaved work from a session that did not close cleanly?
 *
 * A journal present at startup means the process died between an edit and a
 * save. Its mere existence is the signal; nothing needs to be written on
 * shutdown for this to work, which is the point -- a crash does not get to run
 * shutdown code.
 */
function hasRecovery(file) {
  return fs.existsSync(journalPath(file));
}

/**
 * Read recoverable work.
 *
 * A corrupt journal returns null rather than throwing: the journal is a
 * best-effort safety net, and failing to open the project because the net is
 * torn would be worse than the crash it was meant to soften.
 */
function readRecovery(file) {
  try {
    const j = JSON.parse(fs.readFileSync(journalPath(file), 'utf8'));
    if (j.journalVersion !== PROJECT_VERSION) return null;
    S.validate(j.project.session);
    return { project: j.project, savedAt: j.savedAt };
  } catch {
    return null;
  }
}

/**
 * Open a project, preferring recoverable work when it exists.
 *
 * Returns which one was used, because silently opening a recovered file
 * without saying so would leave an operator unsure what they are looking at.
 */
function openWithRecovery(file) {
  const saved = open(file);
  if (!hasRecovery(file)) return { project: saved, recovered: false };

  const rec = readRecovery(file);
  if (!rec) {
    return { project: saved, recovered: false, recoveryCorrupt: true };
  }
  return {
    project: rec.project,
    recovered: true,
    recoveredFrom: rec.savedAt,
    savedVersion: saved,
  };
}

module.exports = {
  PROJECT_VERSION,
  PROJECT_EXT,
  createProject,
  save,
  open,
  atomicWrite,
  hashMedia,
  checkMedia,
  journal,
  clearJournal,
  hasRecovery,
  readRecovery,
  openWithRecovery,
  journalPath,
};
