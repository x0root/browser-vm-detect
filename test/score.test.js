import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { score, mergeWeights, fromLogger, detect, detectSync, DEFAULT_WEIGHTS, parseList } from '../src/index.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const hostSample = fixture('vm-sample-host.json');
const devOffSample = fixture('vm-sample-vmware-3d-off.json');
const A = fixture('vm-a-edge145-3d-off.json');
const B = fixture('vm-b-edge145-3d-on.json');
const C = fixture('vm-c-edge159-3d-on-gpu-blocklist-ignored.json');
const D = fixture('vm-d-edge159-3d-on-default-flags.json');
const E = fixture('real-e-edge159-laptop.json');

const BASIC = 'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const VMWARE = 'ANGLE (VMware, VMware SVGA 3D (0x00000405) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const INTEL = 'ANGLE (Intel, Intel(R) UHD Graphics (0x0000468B) Direct3D11 vs_5_0 ps_5_0, D3D11)';

// Minimal realistic snapshot builder; override only what a test cares about.
function snapshot(overrides = {}) {
  const base = {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
    languages: ['en-US', 'en'],
    timezone: 'UTC',
    hardwareConcurrency: 8,
    deviceMemory: 8,
    webdriver: false,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040 },
    window: { outerWidth: 1920, outerHeight: 1040, innerWidth: 1920, innerHeight: 940, devicePixelRatio: 1 },
    webglHardwareOnly: true,
    webgl2: {
      available: true,
      renderer: 'WebKit WebGL',
      vendor: 'WebKit',
      unmaskedRenderer: INTEL,
      unmaskedVendor: 'Google Inc. (Intel)',
      extensions: []
    },
    webgl1: {
      available: true,
      renderer: 'WebKit WebGL',
      vendor: 'WebKit',
      unmaskedRenderer: INTEL,
      unmaskedVendor: 'Google Inc. (Intel)',
      extensions: []
    },
    webgpu: { available: true, vendor: 'intel', architecture: 'gen-12lp', device: '', description: '', fallback: false },
    uaData: {
      brands: [
        { brand: 'Google Chrome', version: '131' },
        { brand: 'Chromium', version: '131' }
      ],
      fullVersionList: [
        { brand: 'Google Chrome', version: '131.0.6778.86' },
        { brand: 'Chromium', version: '131.0.6778.86' }
      ],
      mobile: false,
      platform: 'Windows'
    }
  };
  return { ...base, ...overrides };
}

function gl(value, extra = {}) {
  return { available: true, renderer: 'WebKit WebGL', vendor: 'WebKit', unmaskedRenderer: value, ...extra };
}

// ---------------------------------------------------------------- real baseline

test('real host sample: real, no spoofing, no reasons', () => {
  const r = score(hostSample);
  assert.equal(r.verdict, 'real');
  assert.equal(r.spoofing, 'no');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.score, DEFAULT_WEIGHTS.bias);
  assert.equal(r.signals.label, 'host');
  assert.equal(r.signals.physicalWidth, 1920);
  assert.equal(r.signals.physicalHeight, 1080);
});

test('real baseline snapshot: real, no spoofing', () => {
  const r = score(snapshot());
  assert.equal(r.verdict, 'real');
  assert.equal(r.spoofing, 'no');
  assert.deepEqual(r.reasons, []);
});

test('host sample through fromLogger and detect(snapshot)', async () => {
  assert.equal(score(fromLogger(hostSample)).verdict, 'real');
  assert.equal((await detect({ snapshot: hostSample })).verdict, 'real');
});

// ---------------------------------------------------------------- hard tier (rule 1)

test('VMware GPU name: vm, hard reason, score above vm threshold', () => {
  const r = score(snapshot({ webgl2: gl(VMWARE, { unmaskedVendor: 'Google Inc. (VMware, Inc.)' }), webgl1: undefined }));
  assert.equal(r.verdict, 'vm');
  assert.ok(r.reasons.some((x) => x.id === 'hard.vm_gpu_renderer'));
  assert.ok(r.reasons.some((x) => x.id === 'hard.vm_gpu_vendor'));
  assert.equal(r.score, 10);
  assert.equal('probability' in r, false);
});

test('VirtualBox, Parallels, QXL, virtio, Bochs, Hyper-V names are hard tier', () => {
  for (const name of ['VBOX', 'VirtualBox Graphics Adapter', 'Parallels Display Adapter', 'Red Hat QXL controller', 'virgl', 'virtio-gpu', 'Bochs', 'Microsoft Hyper-V Video']) {
    const r = score(snapshot({ webgl2: gl(`ANGLE (${name})`), webgl1: undefined }));
    assert.equal(r.verdict, 'vm', name);
    assert.ok(r.reasons.some((x) => x.id === 'hard.vm_gpu_renderer'), name);
  }
});

test('Basic Render is NOT a hard signal, even with hardwareOnly true', () => {
  const r = score(snapshot({ webgl2: gl(BASIC), webgl1: undefined }));
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  assert.ok(r.reasons.some((x) => x.id === 'medium.software_renderer'));
});

// ---------------------------------------------------------------- medium tier (rule 2)

test('software renderer alone: unsure, never vm', () => {
  const r = score(snapshot({ webgl2: gl('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'), webgl1: undefined }));
  assert.equal(r.verdict, 'unsure');
  assert.ok(r.reasons.some((x) => x.id === 'medium.software_renderer'));
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  assert.equal(r.spoofing, 'no');
});

test('llvmpipe is a software renderer -> unsure', () => {
  const r = score(snapshot({ webgl2: gl('ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits))'), webgl1: undefined }));
  assert.equal(r.verdict, 'unsure');
  assert.ok(r.reasons.some((x) => x.id === 'medium.software_renderer'));
});

test('webglHardwareOnly false alone: unsure (rule 2)', () => {
  const r = score(snapshot({ webglHardwareOnly: false, webgpu: null }));
  assert.equal(r.verdict, 'unsure');
  assert.deepEqual(r.reasons.map((x) => x.id), ['medium.webgl_no_hardware']);
  assert.equal(r.score, 0.5);
});

test('generic VGA adapter is not scored; hardwareOnly false is what makes it unsure', () => {
  const vga = 'ANGLE (Standard VGA Graphics Adapter)';
  const withHw = score(snapshot({ webgl2: gl(vga), webgl1: undefined }));
  assert.equal(withHw.verdict, 'real');
  assert.deepEqual(withHw.reasons, []);

  const noHw = score(snapshot({ webgl2: gl(vga), webgl1: undefined, webglHardwareOnly: false, webgpu: null }));
  assert.equal(noHw.verdict, 'unsure');
  assert.deepEqual(noHw.reasons.map((x) => x.id), ['medium.webgl_no_hardware']);
});

test('medium tier is capped: software + no-hardware cannot reach vm', () => {
  const r = score(snapshot({ webgl2: gl(BASIC), webgl1: undefined, webglHardwareOnly: false, webgpu: null }));
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  const mediumSum = r.reasons.filter((x) => x.tier === 'medium').reduce((a, x) => a + x.weight, 0);
  assert.ok(mediumSum <= DEFAULT_WEIGHTS.tierCaps.medium + 1e-9);
  assert.equal(r.score, 1.5);
});

// ---------------------------------------------------------------- missing / blocked / unknown

test('missing fields (empty snapshot): real, spoofing unknown, no crash', () => {
  const r = score({});
  assert.equal(r.verdict, 'real');
  assert.equal(r.spoofing, 'unknown');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.signals.webgl1, null);
  assert.equal(r.signals.webglHardwareOnly, null);
  assert.equal(score(undefined).verdict, 'real');
  assert.equal(score(null).verdict, 'real');
});

test('missing fields: only webglHardwareOnly false -> unsure', () => {
  const r = score({ webglHardwareOnly: false });
  assert.equal(r.verdict, 'unsure');
  assert.deepEqual(r.reasons.map((x) => x.id), ['medium.webgl_no_hardware']);
  assert.equal(r.spoofing, 'unknown');
});

test('missing fields: no webgpu key and no webglHardwareOnly key with a real GPU -> real', () => {
  const s = snapshot({ webgpu: undefined, webglHardwareOnly: undefined });
  delete s.webgpu;
  delete s.webglHardwareOnly;
  const r = score(s);
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons, []);
});

test('blocked WebGL (context creation error): unsure via medium.no_webgl', () => {
  const r = score(
    snapshot({
      webglHardwareOnly: undefined,
      webgl1: { available: false, eventError: 'WebGL is disabled by policy' },
      webgl2: { available: false, eventError: 'WebGL is disabled by policy' },
      webgpu: undefined
    })
  );
  assert.equal(r.verdict, 'unsure');
  assert.deepEqual(r.reasons.map((x) => x.id), ['medium.no_webgl']);
  assert.equal(r.score, 1.0);
});

test('blocked WebGL + hardwareOnly false + 2 cores + no adapter: unsure, never vm', () => {
  const r = score(
    snapshot({
      webglHardwareOnly: false,
      webgl1: { available: false },
      webgl2: { available: false },
      webgpu: { available: true, adapter: null },
      hardwareConcurrency: 2
    })
  );
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  assert.equal(r.score, 2.5);
  assert.ok(r.score < DEFAULT_WEIGHTS.thresholds.vm);
});

test('no WebGL -> unsure even when a hardware WebGPU adapter exists (rule 2)', () => {
  const r = score(
    snapshot({
      webgl1: { available: false },
      webgl2: { available: false },
      webgpu: { available: true, vendor: 'intel', architecture: 'gen-12lp' }
    })
  );
  assert.equal(r.verdict, 'unsure');
  assert.deepEqual(r.reasons.map((x) => x.id), ['medium.no_webgl']);
});

test('unknown GPU names do not trigger hard or medium', () => {
  for (const name of ['ANGLE (Foo Corp, Bar Graphics 9000 Direct3D11, D3D11)', 'Mystery GPU', 'ANGLE (ARM, Mali-G715)']) {
    const r = score(snapshot({ webgl2: gl(name), webgl1: gl(name) }));
    assert.equal(r.verdict, 'real', name);
    assert.deepEqual(r.reasons, [], name);
    assert.equal(r.spoofing, 'no', name);
  }
});

test('WebGL present but renderer strings missing everywhere -> real (no evidence)', () => {
  const r = score(
    snapshot({
      webgl2: { available: true },
      webgl1: { available: true },
      webgpu: undefined
    })
  );
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons, []);
});

test('webgl1 only available (webgl2 failed): not treated as no WebGL', () => {
  const r = score(snapshot({ webgl2: { available: false }, webgl1: gl(INTEL) }));
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons, []);
});

// ---------------------------------------------------------------- weak tier: supporting only

test('cores and missing WebGPU adapter are supporting reasons only', () => {
  const r = score(snapshot({ webglHardwareOnly: false, webgpu: { available: true, adapter: null }, hardwareConcurrency: 2 }));
  assert.equal(r.verdict, 'unsure'); // unsure comes from medium, not weak
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('weak.few_cores'));
  assert.ok(ids.includes('weak.no_webgpu_adapter'));
  assert.ok(r.score < DEFAULT_WEIGHTS.thresholds.vm);
});

test('weak signals alone never leave real, even when stacked with unscored fields', () => {
  const r = score(
    snapshot({
      hardwareConcurrency: 2,
      deviceMemory: 2,
      screen: { width: 800, height: 600 },
      webdriver: true
    })
  );
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons.map((x) => x.id), ['weak.few_cores']);
  assert.equal(r.score, -3);
});

test('screen size, RAM, window, webdriver and HeadlessChrome are not scored', () => {
  const r = score(
    snapshot({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
      uaData: undefined,
      webdriver: true,
      deviceMemory: 1,
      screen: { width: 800, height: 600 },
      window: { outerWidth: 800, outerHeight: 600, innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 }
    })
  );
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.score, DEFAULT_WEIGHTS.bias);
});

test('legacy voices/devices fields are ignored and dropped from signals', () => {
  const legacy = snapshot({
    voices: { available: true, count: 0, local: 0, languages: [] },
    devices: { available: true, audioinput: 0, audiooutput: 0, videoinput: 0 }
  });
  const r = score(legacy);
  assert.equal(r.verdict, 'real');
  assert.deepEqual(r.reasons, []);
  assert.equal('voices' in r.signals, false);
  assert.equal('devices' in r.signals, false);
  const normalized = fromLogger({ ...legacy, label: 'legacy', schema: 'vm-logger/1' });
  assert.equal('voices' in normalized, false);
  assert.equal('devices' in normalized, false);
  assert.equal(normalized.label, 'legacy');
});

// ---------------------------------------------------------------- spoofing (separate)

test('spoofing: WebGL vendor says Intel, renderer says NVIDIA -> spoofing yes, verdict real', () => {
  const r = score(
    snapshot({
      webgl2: gl('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)', { unmaskedVendor: 'Google Inc. (Intel)' })
    })
  );
  assert.equal(r.spoofing, 'yes');
  assert.equal(r.verdict, 'real');
  assert.ok(r.spoofingReasons.some((x) => x.id === 'webgl_vendor_renderer'));
});

test('spoofing: WebGL Intel vs WebGPU nvidia -> spoofing yes', () => {
  const r = score(snapshot({ webgpu: { available: true, vendor: 'nvidia', architecture: 'ampere', device: '', description: '', fallback: false } }));
  assert.equal(r.spoofing, 'yes');
  assert.ok(r.spoofingReasons.some((x) => x.id === 'webgl_webgpu_vendor'));
  assert.equal(r.verdict, 'real');
});

test('spoofing: UA vs UA-CH version and platform mismatch', () => {
  const r = score(
    snapshot({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      webgl2: gl('ANGLE (Apple, Apple M1)', { unmaskedVendor: 'Google Inc. (Apple)' }),
      webgpu: { available: true, vendor: 'apple', architecture: 'apple-m1', device: '', description: '', fallback: false }
    })
  );
  assert.equal(r.spoofing, 'yes');
  const ids = r.spoofingReasons.map((x) => x.id);
  assert.ok(ids.includes('ua_uach_version'));
  assert.ok(ids.includes('platform_uach'));
});

test('spoofing: Android reports platform Linux armv8l -> not a mismatch', () => {
  const r = score(
    snapshot({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      uaData: { ...snapshot().uaData, platform: 'Android', mobile: true },
      webgl2: gl('ANGLE (ARM, Mali-G715)', { unmaskedVendor: 'Google Inc. (ARM)' }),
      webgpu: { available: false }
    })
  );
  assert.equal(r.spoofingReasons.some((x) => x.id === 'platform_uach'), false);
});

test('spoofing unknown when no consistency API is available', () => {
  assert.equal(score({ webgl1: null, webgl2: null, webgpu: null, uaData: null }).spoofing, 'unknown');
});

// ---------------------------------------------------------------- weights, timing, network

test('weights override: lowering the hard weight changes the verdict', () => {
  const vm = snapshot({ webgl2: gl(VMWARE, { unmaskedVendor: 'Google Inc. (VMware, Inc.)' }), webgl1: undefined });
  assert.equal(score(vm).verdict, 'vm');
  const tuned = score(vm, { weights: { checks: { 'hard.vm_gpu_renderer': { weight: 4.5 }, 'hard.vm_gpu_vendor': { weight: 0 } } } });
  assert.equal(tuned.verdict, 'unsure');
  assert.equal(tuned.model.bias, DEFAULT_WEIGHTS.bias);
  assert.equal(tuned.reasons[0].label, 'virtual GPU renderer name');
  assert.equal(mergeWeights(DEFAULT_WEIGHTS, { bias: 1 }).checks['hard.vm_gpu_renderer'].weight, 8);
});

test('network list hit is weak and never decides on its own', () => {
  const list = parseList('10.0.0.0/8');
  const r = score(snapshot(), { network: { listed: true, source: 'x4bnet', matchedCidr: '10.0.0.0/8' } });
  assert.equal(r.verdict, 'real');
  assert.ok(r.reasons.some((x) => x.id === 'network.ip_list'));
  assert.equal(score(snapshot(), { ip: '10.1.2.3', ipList: list }).reasons.some((x) => x.id === 'network.ip_list'), true);
  assert.equal(score(snapshot(), { ip: '8.8.8.8', ipList: list }).reasons.some((x) => x.id === 'network.ip_list'), false);
});

test('timing is off by default and only recorded', () => {
  const timing = { available: true, ratio: 9.5, ratios: [9, 9.5, 10] };
  const off = score(snapshot({ timing }));
  assert.equal(off.reasons.some((x) => x.id === 'timing.slow_readback'), false);
  assert.equal(off.signals.timing.ratio, 9.5);

  const on = score(snapshot({ timing }), { weights: { timing: { enabled: true } } });
  assert.ok(on.reasons.some((x) => x.id === 'timing.slow_readback'));
  assert.equal(on.verdict, 'real');
});

test('detectSync collects from a browser-like env and flags a VMware VM', () => {
  const UNMASKED_RENDERER_WEBGL = 0x9246;
  const UNMASKED_VENDOR_WEBGL = 0x9245;
  const glCtx = {
    VERSION: 0x1f02,
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    MAX_TEXTURE_SIZE: 0x0d33,
    getParameter(p) {
      return {
        [0x1f02]: 'WebGL 2.0',
        [0x1f01]: 'WebKit WebGL',
        [0x1f00]: 'WebKit',
        [0x0d33]: 16384,
        [UNMASKED_RENDERER_WEBGL]: VMWARE,
        [UNMASKED_VENDOR_WEBGL]: 'Google Inc. (VMware, Inc.)'
      }[p];
    },
    getExtension(name) {
      return name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL, UNMASKED_VENDOR_WEBGL } : null;
    },
    getSupportedExtensions() {
      return ['WEBGL_debug_renderer_info'];
    }
  };
  const env = {
    isSecureContext: true,
    navigator: { userAgent: 'Chrome/131', platform: 'Win32', languages: ['en-US'], hardwareConcurrency: 4, deviceMemory: 4, webdriver: false },
    screen: { width: 1920, height: 1080 },
    window: { outerWidth: 1920, innerWidth: 1920, devicePixelRatio: 1 },
    document: { createElement: () => ({ addEventListener() {}, getContext: (kind) => (kind === 'webgl2' ? glCtx : null) }) }
  };
  const r = detectSync({ env });
  assert.equal(r.verdict, 'vm');
  assert.equal(r.signals.webglHardwareOnly, true);
  assert.ok(r.reasons.some((x) => x.id === 'hard.vm_gpu_renderer'));
});

// ---------------------------------------------------------------- condensed real runs A-E

test('condensed fixtures A-E are marked condensed and match their labels', () => {
  for (const [name, f, expectedLabel] of [
    ['A', A, 'vmware-3d-off-edge145'],
    ['B', B, 'vmware-3d-on-edge145'],
    ['C', C, 'vmware-3d-on-edge159-gpu-blocklist-ignored'],
    ['D', D, 'vmware-3d-on-edge159-default'],
    ['E', E, 'real-laptop-edge159']
  ]) {
    assert.equal(f.condensed, true, name);
    assert.equal(f.label, expectedLabel, name);
    assert.match(f.source, /Condensed from a real run/i, name);
  }
});

test('A: 3D off, Basic Render, hardwareOnly false -> unsure', () => {
  const r = score(A);
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.spoofing, 'no');
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('medium.software_renderer'));
  assert.ok(ids.includes('medium.webgl_no_hardware'));
  assert.ok(ids.includes('weak.few_cores'));
  assert.ok(ids.includes('weak.no_webgpu_adapter'));
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  assert.equal(r.score, 2.5);
});

test('B: 3D on, default flags, still Basic Render -> unsure; legacy voice data is not collected', () => {
  const r = score(B);
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.spoofing, 'no');
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('medium.software_renderer'));
  assert.ok(ids.includes('medium.webgl_no_hardware'));
  assert.equal(ids.some((id) => id.includes('voice')), false);
  assert.equal('voices' in r.signals, false);
  assert.equal('devices' in r.signals, false);
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
});

test('C: VMware SVGA 3D shown (ignore-gpu-blocklist) -> vm', () => {
  const r = score(C);
  assert.equal(r.verdict, 'vm');
  assert.equal(r.spoofing, 'no');
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('hard.vm_gpu_renderer'));
  assert.equal(ids.includes('medium.webgl_no_hardware'), false);
  assert.equal(ids.includes('medium.software_renderer'), false);
  assert.equal(r.score, 5);
});

test('D: 3D on, default flags, Basic Render -> unsure', () => {
  const r = score(D);
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.spoofing, 'no');
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('medium.software_renderer'));
  assert.ok(ids.includes('medium.webgl_no_hardware'));
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
});

test('E: real laptop, Intel graphics, hardwareOnly true -> real, no reasons', () => {
  const r = score(E);
  assert.equal(r.verdict, 'real');
  assert.equal(r.spoofing, 'no');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.score, DEFAULT_WEIGHTS.bias);
});

// ---------------------------------------------------------------- checks actually ran

test('checks: real GPU reports GPU checks as pass, blank snapshot reports unknown', () => {
  const gpu = score(snapshot());
  assert.equal(gpu.verdict, 'real');
  assert.equal(gpu.checks['hard.vm_gpu_renderer'], 'pass');
  assert.equal(gpu.checks['hard.vm_gpu_vendor'], 'pass');
  assert.equal(gpu.checks['medium.software_renderer'], 'pass');
  assert.equal(gpu.checks['medium.webgl_no_hardware'], 'pass');
  assert.equal(gpu.checks['medium.no_webgl'], 'pass');
  assert.equal(gpu.checks['weak.few_cores'], 'pass');
  assert.equal(gpu.checks['weak.low_cores'], 'pass');
  assert.equal(gpu.checks['weak.no_webgpu_adapter'], 'pass');
  assert.equal(gpu.checks['timing.slow_readback'], 'disabled');
  assert.equal(gpu.checks['network.ip_list'], 'unknown');

  const blank = score({});
  assert.equal(blank.verdict, 'real');
  for (const id of [
    'hard.vm_gpu_renderer',
    'hard.vm_gpu_vendor',
    'medium.software_renderer',
    'medium.webgl_no_hardware',
    'medium.no_webgl',
    'weak.few_cores',
    'weak.low_cores',
    'weak.no_webgpu_adapter',
    'network.ip_list'
  ]) {
    assert.equal(blank.checks[id], 'unknown', id);
  }
  // Same verdict, different evidence: this is what the checks field is for.
  assert.notDeepEqual(blank.checks, gpu.checks);
});

test('checks: snapshot with no WebGL data at all is distinguishable from blocked WebGL', () => {
  const noData = score(snapshot({ webgl1: undefined, webgl2: undefined, webglHardwareOnly: undefined, webgpu: undefined }));
  assert.equal(noData.verdict, 'real');
  assert.equal(noData.checks['medium.no_webgl'], 'unknown');
  assert.equal(noData.checks['medium.webgl_no_hardware'], 'unknown');
  assert.equal(noData.checks['medium.software_renderer'], 'unknown');

  const blocked = score(
    snapshot({
      webglHardwareOnly: false,
      webgl1: { available: false, eventError: 'blocked' },
      webgl2: { available: false, eventError: 'blocked' },
      webgpu: undefined
    })
  );
  assert.equal(blocked.verdict, 'unsure');
  assert.equal(blocked.checks['medium.no_webgl'], 'hit');
  assert.equal(blocked.checks['medium.webgl_no_hardware'], 'hit');
  assert.equal(blocked.checks['medium.software_renderer'], 'unknown'); // no GPU string to inspect
});

test('checks: hit/pass/unknown/disabled statuses across fixtures and options', () => {
  const c = score(C);
  assert.equal(c.checks['hard.vm_gpu_renderer'], 'hit');
  assert.equal(c.checks['hard.vm_gpu_vendor'], 'unknown'); // vendor was not in the condensed notes
  assert.equal(c.checks['medium.software_renderer'], 'pass');
  assert.equal(c.checks['medium.webgl_no_hardware'], 'pass');
  assert.equal(c.checks['medium.no_webgl'], 'pass');
  assert.equal(c.checks['weak.few_cores'], 'hit');
  assert.equal(c.checks['weak.no_webgpu_adapter'], 'hit');

  const a = score(A);
  assert.equal(a.checks['medium.software_renderer'], 'hit');
  assert.equal(a.checks['medium.webgl_no_hardware'], 'hit');

  const e = score(E);
  assert.deepEqual(
    Object.entries(e.checks).filter(([, v]) => v !== 'pass' && v !== 'disabled' && v !== 'unknown'),
    []
  );

  // Network check status reflects whether a lookup was supplied.
  const list = parseList('10.0.0.0/8');
  assert.equal(score(snapshot(), { ip: '10.1.2.3', ipList: list }).checks['network.ip_list'], 'hit');
  assert.equal(score(snapshot(), { ip: '8.8.8.8', ipList: list }).checks['network.ip_list'], 'pass');
  assert.equal(score(snapshot()).checks['network.ip_list'], 'unknown');

  // Timing check runs only when enabled and data exists.
  const timing = { available: true, ratio: 1.2, ratios: [1.2] };
  assert.equal(score(snapshot({ timing }), { weights: { timing: { enabled: true } } }).checks['timing.slow_readback'], 'pass');
  assert.equal(score(snapshot({ timing })).checks['timing.slow_readback'], 'disabled');
  assert.equal(score(snapshot(), { weights: { timing: { enabled: true } } }).checks['timing.slow_readback'], 'unknown');
});

test('scoring is idempotent: an already-normalized snapshot (fromLogger) loses no reasons', () => {
  const direct = score(A);
  const viaLogger = score(fromLogger(A));
  assert.deepEqual(viaLogger.reasons.map((x) => x.id), direct.reasons.map((x) => x.id));
  assert.ok(viaLogger.reasons.some((x) => x.id === 'weak.no_webgpu_adapter'));
  const twice = score(direct.signals);
  assert.deepEqual(twice.reasons.map((x) => x.id), direct.reasons.map((x) => x.id));
  assert.equal(twice.score, direct.score);
});

test('full VMware 3D-off sample (previous run) still unsure under the v0.1 rules', () => {
  const r = score(devOffSample);
  assert.equal(r.verdict, 'unsure');
  assert.equal(r.spoofing, 'no');
  const ids = r.reasons.map((x) => x.id);
  assert.ok(ids.includes('medium.software_renderer'));
  assert.ok(ids.includes('medium.webgl_no_hardware'));
  assert.ok(ids.includes('weak.few_cores'));
  assert.ok(ids.includes('weak.no_webgpu_adapter'));
  assert.equal(ids.includes('weak.mid_ram'), false);
  assert.equal('voices' in r.signals, false);
  assert.equal('devices' in r.signals, false);
  assert.equal(r.reasons.some((x) => x.tier === 'hard'), false);
  assert.equal(r.score, 2.5);
});
