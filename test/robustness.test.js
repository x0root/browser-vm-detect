import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  score,
  mergeWeights,
  DEFAULT_WEIGHTS,
  normalizeSnapshot,
  collectFromBrowser,
  collectFromBrowserSync,
  detect,
  detectSync,
  fromLogger
} from '../src/index.js';

const INTEL = 'ANGLE (Intel, Intel(R) UHD Graphics (0x0000468B) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const GPU_CHECKS = [
  'hard.vm_gpu_renderer',
  'hard.vm_gpu_vendor',
  'medium.software_renderer',
  'medium.webgl_no_hardware',
  'medium.no_webgl'
];

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

// ---------------------------------------------------------------- item 2: mergeWeights

test('mergeWeights deep-clones defaults: editing a merged override cannot corrupt DEFAULT_WEIGHTS (regression)', () => {
  const before = JSON.stringify(DEFAULT_WEIGHTS);
  const w = mergeWeights(DEFAULT_WEIGHTS, { checks: { 'hard.vm_gpu_renderer': { weight: 1 } } });

  assert.notEqual(w, DEFAULT_WEIGHTS);
  assert.notEqual(w.thresholds, DEFAULT_WEIGHTS.thresholds);
  assert.notEqual(w.tierCaps, DEFAULT_WEIGHTS.tierCaps);
  assert.notEqual(w.timing, DEFAULT_WEIGHTS.timing);
  assert.notEqual(w.network, DEFAULT_WEIGHTS.network);
  assert.notEqual(w.checks, DEFAULT_WEIGHTS.checks);
  assert.notEqual(w.checks['weak.low_cores'], DEFAULT_WEIGHTS.checks['weak.low_cores']);
  assert.equal(w.checks['hard.vm_gpu_renderer'].weight, 1);
  assert.equal(w.checks['hard.vm_gpu_renderer'].label, DEFAULT_WEIGHTS.checks['hard.vm_gpu_renderer'].label);

  w.thresholds.unsure = 100;
  w.tierCaps.medium = 99;
  w.timing.enabled = true;
  w.network.maxPerCheck = 0;
  w.checks['weak.low_cores'].weight = 0;
  w.checks['hard.vm_gpu_renderer'].weight = 50;
  w.checks['hard.vm_gpu_renderer'].label = 'changed';

  assert.equal(JSON.stringify(DEFAULT_WEIGHTS), before);
  assert.equal(score({ webglHardwareOnly: false }).verdict, 'unsure');
  assert.equal(score({ webglHardwareOnly: false }).score, 0.5);
});

test('mergeWeights with no override also returns independent nested objects', () => {
  const before = JSON.stringify(DEFAULT_WEIGHTS);
  const w = mergeWeights(DEFAULT_WEIGHTS);
  assert.notEqual(w, DEFAULT_WEIGHTS);
  assert.notEqual(w.thresholds, DEFAULT_WEIGHTS.thresholds);
  w.thresholds.vm = 1000;
  w.checks['hard.vm_gpu_renderer'].weight = 0;
  assert.equal(JSON.stringify(DEFAULT_WEIGHTS), before);
});

test('result.model does not alias DEFAULT_WEIGHTS nested objects', () => {
  const before = JSON.stringify(DEFAULT_WEIGHTS);
  const r = score({});
  r.model.thresholds.unsure = 100;
  r.model.tierCaps.medium = 99;
  assert.equal(JSON.stringify(DEFAULT_WEIGHTS), before);
  assert.equal(score({ webglHardwareOnly: false }).verdict, 'unsure');
});

test('mergeWeights ignores __proto__/constructor/prototype override keys (regression)', () => {
  const evil = JSON.parse(
    '{"__proto__":{"injected":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"x":1},"bias":-4}'
  );
  const w = mergeWeights(DEFAULT_WEIGHTS, evil);
  assert.equal(Object.getPrototypeOf(w), Object.prototype);
  assert.equal(w.injected, undefined);
  assert.equal(w.x, undefined);
  assert.equal({}.injected, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(w.bias, -4);

  const nested = mergeWeights(DEFAULT_WEIGHTS, JSON.parse('{"checks":{"__proto__":{"weight":9},"x":{"__proto__":{"polluted":true}}}}'));
  assert.equal(Object.getPrototypeOf(nested.checks), Object.prototype);
  assert.equal(Object.getPrototypeOf(nested.checks.x), Object.prototype);
  assert.equal(nested.checks.x.polluted, undefined);
  assert.equal(nested.checks['hard.vm_gpu_renderer'].weight, 8);

  const r = score({}, { weights: evil });
  assert.equal(r.verdict, 'real');
  assert.equal(Object.getPrototypeOf(r.model.thresholds), Object.prototype);
});

// ---------------------------------------------------------------- item 8: score(…, null)

test('score(snapshot, null) and other non-object options do not throw (regression)', () => {
  assert.equal(score({}, null).verdict, 'real');
  assert.equal(score(null, null).verdict, 'real');
  assert.equal(score({ webglHardwareOnly: false }, null).verdict, 'unsure');
  assert.equal(score({ webglHardwareOnly: false }, undefined).verdict, 'unsure');
  assert.equal(score({ webglHardwareOnly: false }, 5).verdict, 'unsure');
  assert.equal(score({ webglHardwareOnly: false }, 'x').verdict, 'unsure');
});

// ---------------------------------------------------------------- items 3, 5, 6: hostile collection

test('collection survives hostile canvas stubs and never rejects; errored GPU probes stay unknown (regression)', async () => {
  const docs = [
    ['createElement throws', { createElement() { throw new Error('no canvas'); } }],
    ['createElement returns null', { createElement: () => null }],
    ['createElement is not a function', { createElement: 5 }],
    ['createElement getter throws', Object.defineProperty({}, 'createElement', { get() { throw new Error('ce getter'); } })],
    ['canvas has no addEventListener', { createElement: () => ({ getContext: () => null }) }],
    ['canvas.addEventListener throws', { createElement: () => ({ addEventListener() { throw new Error('ae'); }, getContext: () => null }) }],
    ['canvas has no getContext', { createElement: () => ({ addEventListener() {} }) }],
    ['getContext throws', { createElement: () => ({ addEventListener() {}, getContext() { throw new Error('gl boom'); } }) }],
    ['getParameter throws', { createElement: () => ({ addEventListener() {}, getContext: () => ({ getParameter() { throw new Error('param boom'); } }) }) }]
  ];

  for (const [name, doc] of docs) {
    const env = { navigator: { hardwareConcurrency: 8 }, document: doc };

    let sync;
    assert.doesNotThrow(() => {
      sync = collectFromBrowserSync(env);
    }, name);
    assert.equal(typeof sync.webgl2.error, 'string', `${name}: sync webgl2 error`);
    assert.equal(typeof sync.webgl1.error, 'string', `${name}: sync webgl1 error`);

    let snap;
    await assert.doesNotReject(async () => {
      snap = await collectFromBrowser(env);
    }, name);
    assert.equal(typeof snap.webgl2.error, 'string', `${name}: async webgl2 error`);
    assert.equal(snap.webglHardwareOnly, null, `${name}: hardwareOnly probe error is null`);

    const r = score(snap);
    assert.equal(r.verdict, 'real', name);
    assert.deepEqual(r.reasons, [], name);
    for (const id of GPU_CHECKS) assert.equal(r.checks[id], 'unknown', `${name}: ${id}`);

    const d = await detect({ env });
    assert.equal(d.verdict, 'real', `${name}: detect`);
    assert.deepEqual(d.reasons, [], `${name}: detect reasons`);
    assert.equal(detectSync({ env }).verdict, 'real', `${name}: detectSync`);
  }
});

test('getHighEntropyValues sync throws / non-promise returns / rejections never reject collection (regression)', async () => {
  const cases = [
    ['sync throw', { getHighEntropyValues() { throw new Error('sync boom'); } }, true],
    ['rejects', { getHighEntropyValues: () => Promise.reject(new Error('async boom')) }, true],
    ['returns undefined', { getHighEntropyValues() { return undefined; } }, true],
    ['returns plain object', { getHighEntropyValues() { return {}; } }, true],
    ['returns null', { getHighEntropyValues() { return null; } }, true],
    ['bad thenable', { getHighEntropyValues() { return { then() { throw new Error('then boom'); } }; } }, true],
    ['not a function', { getHighEntropyValues: 5 }, false]
  ];

  for (const [name, uad, expectError] of cases) {
    const env = { navigator: { userAgentData: { brands: [], mobile: false, platform: 'Windows', ...uad } } };
    let snap;
    await assert.doesNotReject(async () => {
      snap = await collectFromBrowser(env);
    }, name);
    if (expectError) assert.equal(typeof snap.uaData.error, 'string', name);
    else assert.equal('error' in snap.uaData, false, name);

    let result;
    await assert.doesNotReject(async () => {
      result = await detect({ env });
    }, name);
    assert.equal(result.verdict, 'real', name);
    assert.deepEqual(result.reasons, [], name);
    assert.equal(typeof JSON.stringify(result), 'string', name);
  }
});

test('probeWebGPU guards navigator.gpu and adapter failures; errored WebGPU check is unknown, not pass/hit (regression)', async () => {
  const failing = [
    ['gpu getter throws', { get gpu() { throw new Error('gpu getter boom'); } }],
    ['requestAdapter not a function', { gpu: { requestAdapter: 5 } }],
    ['requestAdapter throws', { gpu: { requestAdapter() { throw new Error('adapter sync boom'); } } }],
    ['requestAdapter rejects', { gpu: { requestAdapter: () => Promise.reject(new Error('adapter async boom')) } }],
    ['bad thenable', { gpu: { requestAdapter() { return { then() { throw new Error('then boom'); } }; } } }]
  ];

  for (const [name, nav] of failing) {
    const env = { navigator: nav };
    let snap;
    await assert.doesNotReject(async () => {
      snap = await collectFromBrowser(env);
    }, name);
    assert.equal(typeof snap.webgpu.error, 'string', name);

    const r = score(snap);
    assert.equal(r.verdict, 'real', name);
    assert.deepEqual(r.reasons, [], name);
    assert.equal(r.checks['weak.no_webgpu_adapter'], 'unknown', name);
    for (const id of GPU_CHECKS) assert.equal(r.checks[id], 'unknown', `${name}: ${id}`);

    const d = await detect({ env });
    assert.equal(d.verdict, 'real', name);
    assert.equal(d.checks['weak.no_webgpu_adapter'], 'unknown', `${name}: detect`);
  }

  // Adapter-info lookup failures are tolerated: the adapter itself was found.
  const infoFails = [
    { requestAdapter: () => Promise.resolve({ info: null, requestAdapterInfo() { return Promise.reject(new Error('info boom')); } }) },
    { requestAdapter: () => Promise.resolve({ info: null, requestAdapterInfo: 5 }) },
    { requestAdapter: () => Promise.resolve({ info: null, requestAdapterInfo() { return undefined; } }) }
  ];
  for (const gpu of infoFails) {
    const snap = await collectFromBrowser({ navigator: { gpu } });
    assert.equal(snap.webgpu.available, true);
    assert.equal(snap.webgpu.error ?? null, null);
    const r = score(snap);
    assert.equal(r.checks['weak.no_webgpu_adapter'], 'pass');
  }

  // A real null adapter is still a legitimate weak-tier hit, not an error.
  const nullAdapter = await collectFromBrowser({ navigator: { gpu: { requestAdapter: () => Promise.resolve(null) } } });
  const r = score(nullAdapter);
  assert.equal(nullAdapter.webgpu.error ?? null, null);
  assert.equal(r.checks['weak.no_webgpu_adapter'], 'hit');
  assert.deepEqual(r.reasons.map((x) => x.id), ['weak.no_webgpu_adapter']);
  assert.equal(r.verdict, 'real');
});

test('a Proxy env that throws on every read never rejects detect/collect; all checks stay unknown (regression)', async () => {
  const env = new Proxy({}, {
    get() { throw new Error('hostile get'); },
    has() { throw new Error('hostile has'); },
    ownKeys() { throw new Error('hostile ownKeys'); }
  });

  let sync;
  assert.doesNotThrow(() => {
    sync = collectFromBrowserSync(env);
  });
  let snap;
  await assert.doesNotReject(async () => {
    snap = await collectFromBrowser(env);
  });

  for (const snapshot of [sync, snap]) {
    const r = score(snapshot);
    assert.equal(r.verdict, 'real');
    assert.deepEqual(r.reasons, []);
    for (const id of [...GPU_CHECKS, 'weak.few_cores', 'weak.low_cores', 'weak.no_webgpu_adapter']) {
      assert.equal(r.checks[id], 'unknown', id);
    }
  }

  const d = await detect({ env });
  assert.equal(d.verdict, 'real');
  assert.equal(d.checks['medium.no_webgl'], 'unknown');
  assert.equal(d.checks['medium.webgl_no_hardware'], 'unknown');
  assert.equal(d.checks['weak.no_webgpu_adapter'], 'unknown');
  assert.equal(detectSync({ env }).verdict, 'real');
});

test('voice and media-device collection is gone: hostile getters are never touched and fields are absent', async () => {
  let touched = 0;
  const nav = {
    hardwareConcurrency: 8,
    get mediaDevices() {
      touched++;
      throw new Error('mediaDevices must not be read');
    }
  };
  const env = {
    navigator: nav,
    get speechSynthesis() {
      touched++;
      throw new Error('speechSynthesis must not be read');
    }
  };

  let sync;
  assert.doesNotThrow(() => {
    sync = collectFromBrowserSync(env);
  });
  let snap;
  await assert.doesNotReject(async () => {
    snap = await collectFromBrowser(env);
  });
  assert.equal(touched, 0);
  for (const snapshot of [sync, snap]) {
    assert.equal('voices' in snapshot, false);
    assert.equal('devices' in snapshot, false);
  }
  const d = await detect({ env });
  assert.equal(touched, 0);
  assert.equal('voices' in d.signals, false);
  assert.equal('devices' in d.signals, false);
});

test('detect() still resolves with a usable verdict when deep timing uses a broken Worker', async () => {
  const origWorker = globalThis.Worker;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class {
    constructor() {}
    postMessage() {
      throw new Error('post boom');
    }
    terminate() {}
  };
  try {
    const r = await detect({
      snapshot: { webglHardwareOnly: false },
      deep: true,
      timing: { timeoutMs: 30 }
    });
    assert.equal(r.verdict, 'unsure');
    assert.equal(r.signals.timing.available, false);
    assert.match(r.signals.timing.error, /post boom/);
  } finally {
    globalThis.Worker = origWorker;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

// ---------------------------------------------------------------- item 9: cloned pass-through data

test('score and normalizeSnapshot clone languages, extensions, uaData and timing', () => {
  const input = {
    hardwareConcurrency: 8,
    webglHardwareOnly: true,
    languages: ['en-US'],
    uaData: { platform: 'Windows', mobile: false, brands: [{ brand: 'Chromium', version: '131' }], fullVersionList: [] },
    webgl1: { available: false },
    webgl2: { available: true, unmaskedRenderer: INTEL, unmaskedVendor: 'Google Inc. (Intel)', extensions: ['EXT_a', 'EXT_b'] },
    timing: { available: true, ratio: 1.2, ratios: [1, 1.2], meta: { nested: 1 } }
  };
  const r = score(input);
  const s = r.signals;

  assert.notEqual(s.languages, input.languages);
  assert.notEqual(s.uaData, input.uaData);
  assert.notEqual(s.uaData.brands, input.uaData.brands);
  assert.notEqual(s.uaData.brands[0], input.uaData.brands[0]);
  assert.notEqual(s.webgl2.extensions, input.webgl2.extensions);
  assert.notEqual(s.timing, input.timing);
  assert.notEqual(s.timing.ratios, input.timing.ratios);
  assert.notEqual(s.timing.meta, input.timing.meta);
  assert.deepEqual(s.timing.meta, { nested: 1 });

  input.languages.push('fr');
  input.uaData.platform = 'Linux';
  input.uaData.brands[0].brand = 'Changed';
  input.webgl2.extensions.push('EXT_c');
  input.timing.ratios.push(99);
  input.timing.meta.nested = 2;

  assert.deepEqual(s.languages, ['en-US']);
  assert.equal(s.uaData.platform, 'Windows');
  assert.equal(s.uaData.brands[0].brand, 'Chromium');
  assert.deepEqual(s.webgl2.extensions, ['EXT_a', 'EXT_b']);
  assert.deepEqual(s.timing.ratios, [1, 1.2]);
  assert.equal(s.timing.meta.nested, 1);
  assert.equal(s.webgl2.unmaskedRenderer, INTEL);
  assert.equal(r.verdict, 'real');

  const normalized = normalizeSnapshot(input);
  assert.notEqual(normalized.languages, input.languages);
  assert.notEqual(normalized.uaData, input.uaData);
  assert.notEqual(normalized.timing, input.timing);
  assert.notEqual(normalized.webgl2.extensions, input.webgl2.extensions);
});

test('signals with BigInt, circular links, throwing toJSON and __proto__ are cloned JSON-safe (regression)', () => {
  const cyclic = { platform: 'Windows', brands: [{ brand: 'Chromium', version: '131' }] };
  cyclic.self = cyclic;

  const badToJson = { toJSON() { throw new Error('toJSON must not survive cloning'); } };
  const input = {
    hardwareConcurrency: 8,
    webglHardwareOnly: true,
    languages: ['en-US', 5n],
    uaData: { ...cyclic, big: 10n, bad: badToJson },
    webgl1: { available: false },
    webgl2: { available: true, unmaskedRenderer: INTEL, extensions: ['EXT_a', 7n, { nested: 1n }] },
    timing: { available: true, ratio: 1, ratios: [1], big: 123n, nested: { n: 456n } }
  };
  input.uaData.self = input.uaData; // a real object cycle, not just a spread copy

  let r;
  assert.doesNotThrow(() => {
    r = score(input);
  });
  let json;
  assert.doesNotThrow(() => {
    json = JSON.stringify(r);
  });
  assert.equal(typeof json, 'string');

  assert.equal(r.verdict, 'real');
  assert.equal(r.signals.uaData.self, '[Circular]');
  assert.equal(r.signals.uaData.big, '10');
  assert.equal(r.signals.uaData.bad.toJSON, undefined);
  assert.deepEqual(r.signals.languages, ['en-US', '5']);
  assert.deepEqual(r.signals.webgl2.extensions, ['EXT_a', '7', { nested: '1' }]);
  assert.equal(r.signals.timing.big, '123');
  assert.equal(r.signals.timing.nested.n, '456');
  assert.equal(JSON.stringify(r.signals).includes('toJSON must not survive'), false);

  const protoInput = JSON.parse('{"languages":["en-US"],"__proto__":{"polluted":true},"webgl2":{"available":true,"extensions":[]}}');
  const n = normalizeSnapshot(protoInput);
  assert.equal(Object.getPrototypeOf(n), Object.prototype);
  assert.equal(n.polluted, undefined);
  assert.equal({}.polluted, undefined);
});

test('fromLogger still normalizes real fixtures after voice/device fields were removed', () => {
  for (const name of [
    'vm-sample-host.json',
    'vm-sample-vmware-3d-off.json',
    'vm-a-edge145-3d-off.json',
    'vm-b-edge145-3d-on.json',
    'vm-c-edge159-3d-on-gpu-blocklist-ignored.json',
    'vm-d-edge159-3d-on-default-flags.json',
    'real-e-edge159-laptop.json'
  ]) {
    const raw = fixture(name);
    const n = fromLogger(raw);
    const r = score(raw);
    assert.equal('voices' in n, false, name);
    assert.equal('devices' in n, false, name);
    assert.equal('voices' in r.signals, false, name);
    assert.equal('devices' in r.signals, false, name);
    assert.equal(r.verdict, score(n).verdict, name);
    assert.equal(r.score, score(n).score, name);
  }
});
