/**
 * Pure scoring core: snapshot in, verdict out. No browser APIs here, so the
 * same code scores live detection, logger JSON files, and training fixtures.
 */

import { DEFAULT_WEIGHTS, mergeWeights } from './weights.js';
import { VIRTUAL_GPU, VIRTUAL_VENDOR, SOFTWARE_GPU } from './patterns.js';
import { checkSpoofing } from './spoofing.js';
import { lookupIp } from './network.js';
import { isSoftwareWebGpu } from './gpu.js';

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// JSON-safe deep clone for pass-through data (uaData, timing, languages,
// extensions). BigInt becomes a string, non-finite numbers and functions become
// null/omitted, circular links become "[Circular]", and __proto__ keys are
// dropped, so JSON.stringify(result) can never throw and result.signals never
// shares mutable objects with the input.
function cloneJsonSafe(value, seen = new WeakMap(), stack = new WeakSet()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'bigint') return value.toString();
  if (type !== 'object') return undefined;
  if (stack.has(value)) return '[Circular]';
  if (seen.has(value)) return seen.get(value);

  stack.add(value);
  let out;
  if (Array.isArray(value)) {
    out = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      let item;
      try {
        item = value[i];
      } catch {
        item = undefined;
      }
      out[i] = cloneJsonSafe(item, seen, stack);
    }
  } else {
    out = {};
    seen.set(value, out);
    let keys = [];
    try {
      keys = Object.keys(value);
    } catch {
      keys = [];
    }
    for (const key of keys) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      let item;
      try {
        item = value[key];
      } catch {
        continue;
      }
      const cloned = cloneJsonSafe(item, seen, stack);
      if (cloned !== undefined) out[key] = cloned;
    }
  }
  stack.delete(value);
  return out;
}

function errorOf(raw) {
  return typeof raw?.error === 'string' && raw.error ? raw.error : null;
}

function normalizeGl(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const error = errorOf(raw);
  return {
    // An errored probe is "no data", never "WebGL unavailable".
    available: !error && raw.available === true,
    renderer: typeof raw.renderer === 'string' ? raw.renderer : null,
    vendor: typeof raw.vendor === 'string' ? raw.vendor : null,
    unmaskedRenderer: typeof raw.unmaskedRenderer === 'string' ? raw.unmaskedRenderer : null,
    unmaskedVendor: typeof raw.unmaskedVendor === 'string' ? raw.unmaskedVendor : null,
    maxTextureSize: num(raw.maxTextureSize),
    extensions: Array.isArray(raw.extensions) ? cloneJsonSafe(raw.extensions) : null,
    error
  };
}

function normalizeGpu(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const error = errorOf(raw);
  if (raw.available !== true || error) {
    return {
      available: raw.available === true && !error,
      hasAdapter: error ? null : false,
      vendor: '',
      architecture: '',
      device: '',
      description: '',
      fallback: false,
      error
    };
  }
  // Probes report { available: true, adapter: null } when requestAdapter() returned null.
  // Also keep a previously normalized hasAdapter so normalizing twice is idempotent.
  const hasAdapter = typeof raw.hasAdapter === 'boolean' ? raw.hasAdapter && raw.adapter !== null : raw.adapter === null ? false : true;
  return {
    available: true,
    hasAdapter,
    vendor: typeof raw.vendor === 'string' ? raw.vendor : '',
    architecture: typeof raw.architecture === 'string' ? raw.architecture : '',
    device: typeof raw.device === 'string' ? raw.device : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    fallback: raw.fallback === true,
    error: null
  };
}

function field(obj, key) {
  try {
    return obj == null ? undefined : obj[key];
  } catch {
    return undefined;
  }
}

/**
 * Fill in missing fields so live collection and logger files share one shape.
 * Legacy `voices` / `devices` fields are ignored (they were never scored).
 * Pass-through objects are deep-cloned so the result never aliases the input.
 */
export function normalizeSnapshot(raw = {}) {
  const r = raw && (typeof raw === 'object' || typeof raw === 'function') ? raw : {};
  const scrRaw = field(r, 'screen');
  const scr = scrRaw && typeof scrRaw === 'object' ? scrRaw : {};
  const winRaw = field(r, 'window');
  const win = winRaw && typeof winRaw === 'object' ? winRaw : {};
  const width = num(field(scr, 'width'));
  const height = num(field(scr, 'height'));
  const dpr = num(field(win, 'devicePixelRatio')) ?? 1;
  const languagesRaw = field(r, 'languages');
  const uaDataRaw = field(r, 'uaData');
  const timingRaw = field(r, 'timing');
  const webglHardwareOnly = field(r, 'webglHardwareOnly');
  const label = field(r, 'label');
  return {
    userAgent: typeof field(r, 'userAgent') === 'string' ? field(r, 'userAgent') : '',
    platform: typeof field(r, 'platform') === 'string' ? field(r, 'platform') : '',
    languages: Array.isArray(languagesRaw) ? cloneJsonSafe(languagesRaw) : [],
    timezone: typeof field(r, 'timezone') === 'string' ? field(r, 'timezone') : null,
    hardwareConcurrency: num(field(r, 'hardwareConcurrency')),
    deviceMemory: num(field(r, 'deviceMemory')),
    webdriver: field(r, 'webdriver') === true,
    maxTouchPoints: num(field(r, 'maxTouchPoints')),
    secureContext: typeof field(r, 'secureContext') === 'boolean' ? field(r, 'secureContext') : null,
    screen: {
      width,
      height,
      availWidth: num(field(scr, 'availWidth')),
      availHeight: num(field(scr, 'availHeight')),
      colorDepth: num(field(scr, 'colorDepth'))
    },
    window: {
      outerWidth: num(field(win, 'outerWidth')),
      outerHeight: num(field(win, 'outerHeight')),
      innerWidth: num(field(win, 'innerWidth')),
      innerHeight: num(field(win, 'innerHeight')),
      devicePixelRatio: dpr
    },
    physicalWidth: width != null ? Math.round(width * dpr) : null,
    physicalHeight: height != null ? Math.round(height * dpr) : null,
    // true = a WebGL context with failIfMajorPerformanceCaveat succeeded.
    webglHardwareOnly: typeof webglHardwareOnly === 'boolean' ? webglHardwareOnly : null,
    webgl1: normalizeGl(field(r, 'webgl1')),
    webgl2: normalizeGl(field(r, 'webgl2')),
    webgpu: normalizeGpu(field(r, 'webgpu')),
    uaData: uaDataRaw && typeof uaDataRaw === 'object' ? cloneJsonSafe(uaDataRaw) : null,
    timing: timingRaw && typeof timingRaw === 'object' ? cloneJsonSafe(timingRaw) : null,
    label: typeof label === 'string' ? label : null
  };
}

function round(x, places = 3) {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}

function glCandidates(s) {
  const out = [];
  for (const [key, gl] of [['webgl2', s.webgl2], ['webgl1', s.webgl1]]) {
    if (!gl || !gl.available || gl.error) continue;
    const value = gl.unmaskedRenderer || gl.renderer;
    if (value) out.push({ source: `${key}.renderer`, value });
  }
  return out;
}

function glVendorCandidates(s) {
  const out = [];
  for (const [key, gl] of [['webgl2', s.webgl2], ['webgl1', s.webgl1]]) {
    if (!gl || !gl.available || gl.error) continue;
    const value = gl.unmaskedVendor || gl.vendor;
    if (value) out.push({ source: `${key}.vendor`, value });
  }
  return out;
}

/**
 * Score a snapshot with weighted log-odds. `score` is a unitless sum of
 * weights, NOT a probability or a chance of being a VM.
 *
 * @param {object} rawSnapshot browser snapshot, logger JSON, or fixture
 * @param {object} [options]
 * @param {object} [options.weights] partial override merged over weights.json
 * @param {{ listed: boolean, source?: string, matchedCidr?: string|null }} [options.network] server-side IP list result
 * @param {string} [options.ip] client IP (server-side only)
 * @param {object} [options.ipList] parsed list from parseList()
 * @returns {object} result
 */
export function score(rawSnapshot, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const s = normalizeSnapshot(rawSnapshot);
  const w = opts.weights ? mergeWeights(DEFAULT_WEIGHTS, opts.weights) : DEFAULT_WEIGHTS;
  const hits = [];

  // Status of every check: 'hit' (signal fired), 'pass' (data present, no
  // signal), 'unknown' (no data was available, so the verdict means "no
  // evidence" rather than "checked and clean") or 'disabled'.
  const checks = {};
  for (const id of Object.keys(w.checks || {})) checks[id] = 'unknown';
  if (checks['timing.slow_readback'] && !w.timing?.enabled) checks['timing.slow_readback'] = 'disabled';
  checks['network.ip_list'] = 'unknown';

  const fired = new Set();
  const add = (id, detail) => {
    const c = w.checks?.[id];
    if (!c || typeof c.weight !== 'number' || c.weight === 0) return;
    if (id in checks) checks[id] = 'hit';
    fired.add(id);
    hits.push({ id, tier: c.tier, label: c.label, detail, rawWeight: c.weight });
  };
  const pass = (id) => {
    if (checks[id] !== 'hit') checks[id] = 'pass';
  };

  // ---- Hard tier: virtual GPU names -------------------------------------
  const renderers = glCandidates(s);
  const vendors = glVendorCandidates(s);

  if (renderers.length) {
    const hardRenderer = renderers.find((r) => VIRTUAL_GPU.test(r.value));
    if (hardRenderer) add('hard.vm_gpu_renderer', `${hardRenderer.source}: ${hardRenderer.value}`);
    if (!fired.has('hard.vm_gpu_renderer')) pass('hard.vm_gpu_renderer');
  }

  if (vendors.length) {
    const hardVendor = vendors.find((v) => VIRTUAL_VENDOR.test(v.value));
    if (hardVendor) add('hard.vm_gpu_vendor', `${hardVendor.source}: ${hardVendor.value}`);
    if (!fired.has('hard.vm_gpu_vendor')) pass('hard.vm_gpu_vendor');
  }

  // ---- Medium tier: no GPU acceleration ---------------------------------
  const softwareRenderer = renderers.find((r) => SOFTWARE_GPU.test(r.value));
  const softwareWebGpu = isSoftwareWebGpu(s.webgpu);
  const webgpuText =
    s.webgpu && s.webgpu.available === true && !s.webgpu.error
      ? [s.webgpu.vendor, s.webgpu.architecture, s.webgpu.device, s.webgpu.description].filter(Boolean).join(' ')
      : '';
  if (softwareRenderer) {
    add('medium.software_renderer', `${softwareRenderer.source}: ${softwareRenderer.value}`);
  } else if (softwareWebGpu) {
    add('medium.software_renderer', `webgpu: ${webgpuText}`);
  } else if (renderers.length || webgpuText) {
    pass('medium.software_renderer');
  }

  // Rule 2: webglHardwareOnly false means no hardware acceleration at all.
  if (s.webglHardwareOnly !== null) {
    if (s.webglHardwareOnly === false) add('medium.webgl_no_hardware', 'webglHardwareOnly is false');
    else pass('medium.webgl_no_hardware');
  }

  // A probe that errored is "no data": it must not count as "no WebGL".
  const probedGl = (gl) => gl !== null && !gl.error;
  const hasWebglProbes = probedGl(s.webgl1) || probedGl(s.webgl2);
  const anyWebgl = Boolean((s.webgl1 && !s.webgl1.error && s.webgl1.available) || (s.webgl2 && !s.webgl2.error && s.webgl2.available));
  if (hasWebglProbes) {
    if (anyWebgl) pass('medium.no_webgl');
    else add('medium.no_webgl', 'WebGL unavailable (webgl1 and webgl2 both failed)');
  }

  // ---- Weak tier: supporting reasons ONLY, never changes the verdict ----
  // Window border, screen size, RAM and webdriver are recorded in signals but
  // deliberately not scored (v0.1).
  if (s.hardwareConcurrency != null) {
    if (s.hardwareConcurrency <= 2) add('weak.few_cores', `hardwareConcurrency = ${s.hardwareConcurrency}`);
    else pass('weak.few_cores');
    if (s.hardwareConcurrency > 2 && s.hardwareConcurrency <= 4) add('weak.low_cores', `hardwareConcurrency = ${s.hardwareConcurrency}`);
    else pass('weak.low_cores');
  }

  if (s.webgpu !== null && !s.webgpu.error) {
    if (s.webgpu.available === true && s.webgpu.hasAdapter === false) {
      add('weak.no_webgpu_adapter', 'requestAdapter() returned null');
    } else {
      pass('weak.no_webgpu_adapter');
    }
  }

  // ---- Timing tier: recorded always, scored only once calibrated --------
  if (s.timing && s.timing.available && typeof s.timing.ratio === 'number' && w.timing?.enabled) {
    if (s.timing.ratio >= w.timing.thresholdRatio) {
      add('timing.slow_readback', `GPU/CPU ratio ${round(s.timing.ratio, 2)} >= ${w.timing.thresholdRatio}`);
    } else {
      pass('timing.slow_readback');
    }
  }

  // ---- Network tier: optional server-side list (weak, VPNs included) ----
  let network = opts.network || null;
  if (!network && opts.ip && opts.ipList) {
    const res = lookupIp(opts.ip, opts.ipList);
    network = { listed: res.listed, source: 'ipList', matchedCidr: res.cidr };
  }
  if (network) {
    if (network.listed && w.network?.enabled !== false && (w.network?.maxPerCheck ?? 0) > 0) {
      checks['network.ip_list'] = 'hit';
      hits.push({
        id: 'network.ip_list',
        tier: 'network',
        label: 'IP is in a VPN/datacenter list',
        detail: `${network.source || 'list'}${network.matchedCidr ? `: ${network.matchedCidr}` : ''}`,
        rawWeight: w.network.maxPerCheck
      });
    } else {
      checks['network.ip_list'] = 'pass';
    }
  }

  // ---- Tier caps: guarantees "medium alone never reaches vm" ------------
  const tierTotals = {};
  for (const h of hits) tierTotals[h.tier] = (tierTotals[h.tier] || 0) + h.rawWeight;
  const scale = {};
  for (const [tier, total] of Object.entries(tierTotals)) {
    const cap = w.tierCaps?.[tier];
    scale[tier] = typeof cap === 'number' && total > cap ? cap / total : 1;
  }

  const reasons = hits.map((h) => ({
    id: h.id,
    tier: h.tier,
    label: h.label,
    detail: h.detail,
    weight: round(h.rawWeight * (scale[h.tier] ?? 1))
  }));

  let total = w.bias;
  for (const h of hits) total += h.rawWeight * (scale[h.tier] ?? 1);
  total = round(total);

  const hasHard = hits.some((h) => h.tier === 'hard');
  let verdict;
  if (total >= w.thresholds.vm && hasHard) verdict = 'vm';
  else if (total >= w.thresholds.unsure) verdict = 'unsure';
  else verdict = 'real';

  const { spoofing, spoofingReasons } = checkSpoofing(s);

  return {
    verdict,
    score: total,
    spoofing,
    spoofingReasons,
    reasons,
    checks,
    signals: s,
    model: {
      version: w.version,
      bias: w.bias,
      thresholds: { ...w.thresholds },
      tierCaps: { ...w.tierCaps }
    }
  };
}
