// The project format for the native audio graph.
//
// THE LIVE C++ OBJECTS ARE NOT THE PROJECT FORMAT.
//
// A session document describes a graph; `buildGraph` constructs a live one from
// it. Nothing reads the C++ objects back to save. That direction matters: a
// format derived from whatever the engine happens to hold in memory drifts as
// the engine changes, and reopening a session then depends on engine internals
// rather than on a written contract.
//
// WHY AUTOMATION LIVES HERE AND NOT IN THE SCHEDULER
//
// `ParameterAutomation` is a REALTIME QUEUE. It has a fixed capacity, its
// cursor only moves forward, and it compacts events once they are consumed --
// so after playing a session it no longer holds the events that already fired.
// That is correct for the audio path and useless as a project format. The
// authoritative timeline is therefore the document; the engine receives it.
// This is how a DAW is arranged: automation data belongs to the project, and
// the engine is given a view of it.
//
// STABLE IDENTIFIERS
//
// Nodes are addressed by string id. The numeric NodeId the graph hands out is a
// live-object detail that depends on construction order, so a format built on
// it would break the moment a node was added earlier in the file.

const path = require('path');
const { AudioGraph } = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));

const SCHEMA_VERSION = 1;

/** Node types the graph can construct today. */
const NODE_TYPES = ['source', 'gain', 'latency', 'bus', 'invert', 'plugin'];

/**
 * Roles a node plays in the mixer.
 *
 * Carried for the project's own sake -- the graph treats a bus and a master
 * identically -- because a session needs to know which node is the master when
 * it is reopened, and which are tracks to show in a mixer.
 */
const NODE_ROLES = ['track', 'aux', 'bus', 'master', 'processor'];

const NODE_PARAMS = ['fader', 'pan', 'mute', 'bypass'];
const SEND_PARAMS = ['level', 'enable'];

function fail(message) {
  throw new Error(`session: ${message}`);
}

/** A new, empty session document. */
function createSession({ sampleRate = 48000, channels = 2, maxBlockSize = 512 } = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    sampleRate,
    channels,
    maxBlockSize,
    nodes: [],
    connections: [],
    automation: [],
    output: null,
    // Reserved, and deliberately present from the start so plugin work attaches
    // to a defined place rather than growing a parallel format later.
    plugins: [],
  };
}

function addNode(session, node) {
  if (!node.id) fail('a node needs an id');
  if (session.nodes.some((n) => n.id === node.id)) fail(`duplicate node id ${node.id}`);
  if (!NODE_TYPES.includes(node.type)) fail(`unknown node type ${node.type}`);
  if (node.role && !NODE_ROLES.includes(node.role)) fail(`unknown node role ${node.role}`);

  session.nodes.push({
    id: node.id,
    type: node.type,
    role: node.role || 'processor',
    // Construction parameters: what the node needs to exist at all.
    params: { ...(node.params || {}) },
    // Mixer state: what the graph applies around the node.
    fader: node.fader ?? 1.0,
    pan: node.pan ?? 0.0,
    muted: node.muted ?? false,
    bypassed: node.bypassed ?? false,
    // Declared so a reopened session knows the channel count without inferring
    // it from whatever the engine defaulted to.
    channels: node.channels ?? session.channels,
    // Plugin identity, its own opaque state, and the latency it reported when
    // it was last loaded. The state blob is base64 of whatever the plugin
    // serialised: the host does not interpret it, because a plugin's
    // parameters are not always its whole state and rebuilding from parameters
    // alone loses the rest.
    plugin: node.plugin ? {
      format: node.plugin.format || 'AudioUnit',
      identifier: node.plugin.identifier,
      name: node.plugin.name || null,
      state: node.plugin.state || null,       // base64, or null
      latencySamples: node.plugin.latencySamples ?? null,
    } : null,
  });
  return session;
}

function connect(session, from, to, opts = {}) {
  if (!session.nodes.some((n) => n.id === from)) fail(`connection from unknown node ${from}`);
  if (!session.nodes.some((n) => n.id === to)) fail(`connection to unknown node ${to}`);
  if (session.connections.some((c) => c.from === from && c.to === to)) {
    fail(`duplicate connection ${from} -> ${to}`);
  }
  const tap = opts.tap ?? 'post';
  if (tap !== 'pre' && tap !== 'post') fail(`tap must be 'pre' or 'post', got ${tap}`);
  session.connections.push({
    from,
    to,
    gain: opts.gain ?? 1.0,
    tap,
    enabled: opts.enabled ?? true,
  });
  return session;
}

/**
 * Record an automation event on the document.
 *
 * `target` is `{ node: id }` or `{ send: [fromId, toId] }`. Events are stored in
 * full, for the whole programme, regardless of where the play head is.
 */
function automate(session, target, param, events) {
  const isSend = Array.isArray(target.send);
  if (!isSend && !target.node) fail('automation target must be { node } or { send: [from, to] }');
  const allowed = isSend ? SEND_PARAMS : NODE_PARAMS;
  if (!allowed.includes(param)) {
    fail(`parameter ${param} is not automatable on ${isSend ? 'a send' : 'a node'}`);
  }
  for (const e of events) {
    if (typeof e.at !== 'number' || e.at < 0) fail('an automation event needs a non-negative "at"');
    if (!Number.isFinite(e.value)) fail('an automation event needs a finite "value"');
  }
  session.automation.push({
    target: isSend ? { send: [...target.send] } : { node: target.node },
    param,
    events: events.map((e) => ({
      at: e.at,
      durationSamples: e.durationSamples ?? 0,
      value: e.value,
    })),
  });
  return session;
}

function setOutput(session, id) {
  if (!session.nodes.some((n) => n.id === id)) fail(`output node ${id} does not exist`);
  session.output = id;
  return session;
}

// ── serialisation ───────────────────────────────────────────────────────────

function serialize(session) {
  validate(session);
  return JSON.stringify(session, null, 2);
}

function deserialize(json) {
  const session = typeof json === 'string' ? JSON.parse(json) : json;
  // The version check lives in validate(), so there is exactly one of it. A
  // duplicate here would look like defence in depth and behave like dead code:
  // removing it changes nothing, which is precisely what makes it untestable.
  validate(session);
  return session;
}

/**
 * Check a document describes a graph that can actually be built.
 *
 * Failing here, with a reason, beats failing halfway through construction and
 * leaving a half-built graph behind.
 */
function validate(session) {
  if (session.schemaVersion !== SCHEMA_VERSION) {
    fail(`unsupported schema version ${session.schemaVersion}; this build reads ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(session.nodes)) fail('nodes must be an array');
  if (!Array.isArray(session.connections)) fail('connections must be an array');

  const ids = new Set();
  for (const n of session.nodes) {
    if (ids.has(n.id)) fail(`duplicate node id ${n.id}`);
    ids.add(n.id);
    if (!NODE_TYPES.includes(n.type)) fail(`unknown node type ${n.type}`);
  }
  for (const c of session.connections) {
    if (!ids.has(c.from)) fail(`connection from unknown node ${c.from}`);
    if (!ids.has(c.to)) fail(`connection to unknown node ${c.to}`);
  }
  for (const a of session.automation || []) {
    if (a.target.node && !ids.has(a.target.node)) {
      fail(`automation on unknown node ${a.target.node}`);
    }
    if (a.target.send) {
      const [f, t] = a.target.send;
      if (!session.connections.some((c) => c.from === f && c.to === t)) {
        fail(`automation on a send that does not exist: ${f} -> ${t}`);
      }
    }
  }
  if (session.output && !ids.has(session.output)) fail(`output node ${session.output} does not exist`);
  return true;
}

// ── reconstruction ──────────────────────────────────────────────────────────

/**
 * Build a live graph from a document.
 *
 * Returns the graph plus the id map, so a caller can address nodes by their
 * stable string ids rather than by whatever numbers the graph assigned.
 */
function buildGraph(session) {
  validate(session);
  const g = new AudioGraph(session.channels);
  const ids = new Map();
  const missingPlugins = [];
  const stateRestoreFailures = [];

  for (const n of session.nodes) {
    let nodeId;
    switch (n.type) {
      case 'source': nodeId = g.addSource(); break;
      case 'gain': nodeId = g.addGain(n.params.gain ?? 1.0); break;
      case 'latency': nodeId = g.addLatency(n.params.latencySamples ?? 0); break;
      case 'bus': nodeId = g.addBus(); break;
      case 'invert': nodeId = g.addInvert(); break;
      case 'plugin': {
        if (!n.plugin || !n.plugin.identifier) fail(`plugin node ${n.id} has no identifier`);
        nodeId = g.addPlugin(n.plugin.identifier, session.sampleRate, session.maxBlockSize);
        if (nodeId === null) {
          // A missing or broken plugin must not stop a session opening. The
          // node is replaced by a pass-through and the failure is reported, so
          // the rest of the mix is still audible and the operator can see
          // exactly what is wrong.
          missingPlugins.push({
            nodeId: n.id,
            identifier: n.plugin.identifier,
            name: n.plugin.name || null,
            reason: g.pluginLastError(),
          });
          nodeId = g.addBus();
        } else if (n.plugin.state) {
          const blob = Buffer.from(n.plugin.state, 'base64');
          if (!g.pluginRestoreState(nodeId, blob)) {
            // The plugin loaded but rejected its stored state. That is a
            // degraded open, not a failed one, and it must be visible.
            stateRestoreFailures.push({
              nodeId: n.id,
              identifier: n.plugin.identifier,
              reason: g.pluginLastError(nodeId),
            });
          }
        }
        break;
      }
      default: fail(`unknown node type ${n.type}`);
    }
    ids.set(n.id, nodeId);
  }

  // Topology first: connections change latency, and the mixer state applied
  // below does not.
  for (const c of session.connections) {
    const ok = g.send(ids.get(c.from), ids.get(c.to), {
      gain: c.gain,
      tap: c.tap,
      enabled: c.enabled,
    });
    if (!ok) fail(`could not connect ${c.from} -> ${c.to}; it may be cyclic`);
  }

  if (session.output) g.setOutput(ids.get(session.output));
  g.prepare(session.sampleRate, session.maxBlockSize);

  // Mixer state after prepare, so nothing here is lost to reallocation.
  for (const n of session.nodes) {
    const id = ids.get(n.id);
    g.setFader(id, n.fader);
    g.setPan(id, n.pan);
    g.setMuted(id, n.muted);
    g.setBypassed(id, n.bypassed);
  }

  // Automation last. Every event is scheduled from the document, so a
  // reconstructed graph carries the whole timeline rather than only the part
  // that had not yet played when the session was saved.
  for (const a of session.automation || []) {
    for (const e of a.events) {
      const ok = a.target.send
        ? g.automateSend(ids.get(a.target.send[0]), ids.get(a.target.send[1]),
                         a.param, e.value, e.at, e.durationSamples)
        : g.automateNode(ids.get(a.target.node), a.param, e.value, e.at, e.durationSamples);
      if (!ok) fail(`could not schedule automation on ${JSON.stringify(a.target)}`);
    }
  }

  // Problems are returned, not thrown. Opening someone else's session on a
  // machine that lacks their plugins is an ordinary event, and the right
  // response is to open it and say what is missing.
  return { graph: g, ids, missingPlugins, stateRestoreFailures };
}

/**
 * Capture the live state of every plugin in a built graph back into the
 * document, ready to save.
 *
 * This is the one place the live objects are read, and only for state a plugin
 * alone can produce. Everything else in the document is authored, not
 * harvested.
 */
function capturePluginState(session, built) {
  for (const n of session.nodes) {
    if (n.type !== 'plugin' || !n.plugin) continue;
    const nodeId = built.ids.get(n.id);
    if (nodeId === undefined) continue;
    const blob = built.graph.pluginSaveState(nodeId);
    if (blob && blob.length > 0) {
      n.plugin.state = Buffer.from(blob).toString('base64');
    }
    const params = built.graph.pluginGetParameters(nodeId);
    if (params) n.plugin.latencySamples = built.graph.getNodeLatency(nodeId);
  }
  return session;
}

module.exports = {
  SCHEMA_VERSION,
  NODE_TYPES,
  NODE_ROLES,
  NODE_PARAMS,
  SEND_PARAMS,
  createSession,
  addNode,
  connect,
  automate,
  setOutput,
  serialize,
  deserialize,
  validate,
  buildGraph,
  capturePluginState,
};
