// VST3 DISCOVERY. Not hosting.
//
// THE DISTINCTION IS THE WHOLE POINT OF THIS FILE.
//
// Discovery reads what is on disk: bundle identity, version, architecture,
// code signature, and — where a plugin ships one — the class metadata in
// `moduleinfo.json`. It loads no binary, calls no plugin code, and requires no
// SDK. Everything here comes from the publicly documented VST3 bundle layout
// and Apple's own tooling.
//
// It is NOT hosting, and nothing in this module may be read as hosting. No
// audio passes through a VST3 plugin anywhere in this codebase. Hosting needs
// a host layer built against the VST 3 SDK, and that layer does not exist yet.
// The obstacle is engineering, not licensing: the SDK is MIT-licensed as of
// 3.8.1 — see native/VST3_EVALUATION.md. Until the host layer exists, every
// entry produced here is marked `hosted: false` with the reason attached, so
// no caller can mistake a catalogue entry for a usable processor.
//
// What this DOES buy today:
//   * an honest inventory of what the user owns, alongside the AU registry
//   * architecture checking, so an Intel-only plugin on Apple Silicon is known
//     before anyone tries to load it
//   * the identity needed to match a VST3 to its AU counterpart, which on this
//     machine exists for every installed VST3

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const VST3_DIRS = [
  '/Library/Audio/Plug-Ins/VST3',
  path.join(process.env.HOME || '', 'Library/Audio/Plug-Ins/VST3'),
];

/** Why no VST3 plugin can be loaded, carried on every entry. */
const HOSTING_BLOCKED_REASON =
  'VST3 hosting requires a host layer built against the VST 3 SDK, and that ' +
  'layer is not implemented yet. This is an engineering gap, not a licensing ' +
  'one: the SDK is MIT-licensed. See native/VST3_EVALUATION.md.';

function readPlist(file) {
  if (!fs.existsSync(file)) return {};
  const r = spawnSync('plutil', ['-convert', 'json', '-o', '-', file],
    { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0 || !r.stdout) return {};
  try { return JSON.parse(r.stdout); } catch { return {}; }
}

/**
 * `moduleinfo.json` is VST3 3.7.5 and later, and most installed plugins
 * predate it — 7 of 69 on this machine ship one. It is also not strict JSON:
 * the format permits trailing commas. Parsed leniently, and its absence is
 * normal rather than an error.
 */
function readModuleInfo(file) {
  if (!fs.existsSync(file)) return null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return null;
  }
}

/** Architectures in the bundle's binary, via lipo. */
function readArchitectures(binary) {
  if (!binary || !fs.existsSync(binary)) return [];
  const r = spawnSync('lipo', ['-archs', binary], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0 || !r.stdout) return [];
  return r.stdout.trim().split(/\s+/).filter(Boolean);
}

/** Code-signing identity, so an unsigned or foreign-signed plugin is visible. */
function readSignature(bundle) {
  const r = spawnSync('codesign', ['-dv', bundle],
    { encoding: 'utf8', timeout: 8000 });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const team = text.match(/TeamIdentifier=(\S+)/);
  const ident = text.match(/Identifier=(\S+)/);
  return {
    signed: /Signature=/.test(text) || /TeamIdentifier=/.test(text),
    identifier: ident ? ident[1] : null,
    teamIdentifier: team && team[1] !== 'not' ? team[1] : null,
  };
}

/** Inspect one .vst3 bundle. Reads files only; loads nothing. */
function inspectBundle(bundlePath) {
  const contents = path.join(bundlePath, 'Contents');
  const plist = readPlist(path.join(contents, 'Info.plist'));
  const exe = plist.CFBundleExecutable;
  const binary = exe ? path.join(contents, 'MacOS', exe) : null;
  const moduleInfo = readModuleInfo(path.join(contents, 'Resources', 'moduleinfo.json'));
  const archs = readArchitectures(binary);

  const audioClasses = moduleInfo && Array.isArray(moduleInfo.Classes)
    ? moduleInfo.Classes.filter((c) => /Audio Module Class/i.test(c.Category || ''))
    : [];

  return {
    format: 'VST3',
    path: bundlePath,
    name: (moduleInfo && moduleInfo.Name) || plist.CFBundleName || path.basename(bundlePath, '.vst3'),
    bundleIdentifier: plist.CFBundleIdentifier || null,
    version: (moduleInfo && moduleInfo.Version) || plist.CFBundleShortVersionString || null,
    vendor: (moduleInfo && moduleInfo['Factory Info'] && moduleInfo['Factory Info'].Vendor) || null,
    architectures: archs,
    // Whether it could even run here, known without loading it.
    architectureCompatible: archs.length === 0 ? null : archs.includes(process.arch === 'arm64' ? 'arm64' : 'x86_64'),
    signature: readSignature(bundlePath),
    // Class metadata when the plugin ships moduleinfo.json; null otherwise.
    classes: audioClasses.map((c) => ({
      cid: c.CID,
      name: c.Name,
      category: c.Category,
      subCategories: c['Sub Categories'] || [],
      sdkVersion: c.SDKVersion || null,
    })),
    hasModuleInfo: Boolean(moduleInfo),

    // The load-bearing honesty. A catalogue entry is not a usable processor.
    hosted: false,
    hostingBlocked: HOSTING_BLOCKED_REASON,
  };
}

/** Enumerate installed VST3 bundles. Reads the filesystem only. */
function discover(dirs = VST3_DIRS) {
  const out = [];
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;   // a missing plug-in directory is normal
    }
    for (const e of entries) {
      if (!e.endsWith('.vst3')) continue;
      try {
        out.push(inspectBundle(path.join(dir, e)));
      } catch (err) {
        // A malformed bundle is catalogued as malformed rather than skipped
        // silently, and certainly rather than thrown.
        out.push({
          format: 'VST3',
          path: path.join(dir, e),
          name: path.basename(e, '.vst3'),
          error: String((err && err.message) || err),
          hosted: false,
          hostingBlocked: HOSTING_BLOCKED_REASON,
        });
      }
    }
  }
  return out;
}

/**
 * Match VST3 plugins to Audio Units that appear to be the same product.
 *
 * Useful right now: VST3 cannot be hosted, AU can, and on this machine every
 * installed VST3 also ships an AU. Naming across formats is not standardised,
 * so this is a heuristic and is labelled one — it is an aid to the operator,
 * never an automatic substitution.
 */
function matchToAudioUnits(vst3List, auList) {
  const normalise = (s) => (s || '')
    .toLowerCase()
    .replace(/^[^:]*:\s*/, '')       // AU names are "Vendor: Product"
    .replace(/[^a-z0-9]+/g, '');

  return vst3List.map((v) => {
    const key = normalise(v.name);
    const au = auList.find((a) => normalise(a.name) === key) || null;
    return {
      vst3: v.name,
      vst3Path: v.path,
      audioUnit: au ? au.identifier : null,
      audioUnitName: au ? au.name : null,
      // A heuristic match, stated as one.
      matchConfidence: au ? 'name-heuristic' : 'none',
    };
  });
}

module.exports = {
  VST3_DIRS,
  HOSTING_BLOCKED_REASON,
  discover,
  inspectBundle,
  matchToAudioUnits,
};
