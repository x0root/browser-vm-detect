/**
 * Browser GPU probes. Kept separate so the logger and the detector read the
 * exact same fields.
 *
 * Every probe is defensive: hostile getters, throwing stubs and non-thenable
 * return values must never reject collection. A probe that could not run
 * reports `error`; the scorer treats that as "unknown" (no data), never as a
 * pass and never as VM evidence.
 */

import { SOFTWARE_GPU } from './patterns.js';

const HIGH_ENTROPY_HINTS = [
  'architecture',
  'bitness',
  'model',
  'platformVersion',
  'uaFullVersion',
  'fullVersionList',
  'formFactors'
];

/** True when a WebGPU adapter looks software-rendered. */
export function isSoftwareWebGpu(webgpu) {
  if (!webgpu || webgpu.available !== true || webgpu.error) return false;
  if (webgpu.fallback === true) return true;
  const text = [webgpu.vendor, webgpu.architecture, webgpu.device, webgpu.description]
    .filter(Boolean)
    .join(' ');
  return text ? SOFTWARE_GPU.test(text) : false;
}

/**
 * True when a WebGL context created with failIfMajorPerformanceCaveat succeeds
 * (Chrome's "hardware accelerated" signal). False when a probe ran and only a
 * software/blocked context was available; null when there is no document or
 * the probe itself failed (so the scorer leaves the check unknown).
 */
export function probeWebGLHardwareOnly(doc = globalThis.document) {
  let createElement;
  try {
    createElement = doc?.createElement;
  } catch {
    return null;
  }
  if (typeof createElement !== 'function') return null;

  let probed = false;
  for (const kind of ['webgl2', 'webgl']) {
    let canvas;
    try {
      canvas = createElement.call(doc, 'canvas');
    } catch {
      continue;
    }
    if (!canvas) continue;
    let getContext;
    let addEventListener;
    try {
      getContext = canvas.getContext;
      addEventListener = canvas.addEventListener;
    } catch {
      continue;
    }
    if (typeof getContext !== 'function' || typeof addEventListener !== 'function') continue;
    try {
      // A real canvas accepts this listener; a stub that throws is not probeable.
      addEventListener.call(canvas, 'webglcontextcreationerror', () => {}, { once: true });
      const gl = getContext.call(canvas, kind, { failIfMajorPerformanceCaveat: true });
      if (gl) {
        // A real context answers a basic getParameter() call; a stub that
        // throws (or lacks the method) is an errored probe, not "hardware".
        if (typeof gl.getParameter !== 'function') continue;
        gl.getParameter(gl.VERSION);
        return true;
      }
      probed = true;
    } catch {
      /* this context kind failed; do not count it as a clean "no hardware" probe */
    }
  }
  return probed ? false : null;
}

/** Probe WebGL1 or WebGL2 via a throwaway canvas. Never throws. */
export function probeWebGL(kind, doc = globalThis.document) {
  let createElement;
  try {
    createElement = doc?.createElement;
  } catch (e) {
    return { available: false, error: String(e), eventError: null };
  }
  if (typeof createElement !== 'function') {
    return { available: false, error: 'no-document', eventError: null };
  }

  let canvas;
  try {
    canvas = createElement.call(doc, 'canvas');
  } catch (e) {
    return { available: false, error: String(e), eventError: null };
  }
  if (!canvas) return { available: false, error: 'canvas-unavailable', eventError: null };

  let getContext;
  let addEventListener;
  try {
    getContext = canvas.getContext;
    addEventListener = canvas.addEventListener;
  } catch (e) {
    return { available: false, error: String(e), eventError: null };
  }
  if (typeof getContext !== 'function' || typeof addEventListener !== 'function') {
    return { available: false, error: 'canvas-unavailable', eventError: null };
  }

  let eventError = null;
  try {
    addEventListener.call(
      canvas,
      'webglcontextcreationerror',
      (e) => {
        eventError = (e && e.statusMessage) || 'context creation error';
      },
      { once: true }
    );
  } catch (e) {
    return { available: false, error: String(e), eventError: null };
  }

  let gl = null;
  try {
    gl = getContext.call(canvas, kind);
  } catch (e) {
    return { available: false, error: String(e), eventError };
  }
  if (!gl) return { available: false, eventError };

  let ext = null;
  let maxTextureSize = null;
  let extensions = null;
  let renderer = null;
  let vendor = null;
  let version = null;
  try {
    version = gl.getParameter(gl.VERSION);
    renderer = gl.getParameter(gl.RENDERER);
    vendor = gl.getParameter(gl.VENDOR);
    maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    ext = gl.getExtension('WEBGL_debug_renderer_info');
    extensions = gl.getSupportedExtensions() || [];
  } catch (e) {
    return { available: false, error: String(e), eventError };
  }

  const out = {
    available: true,
    version,
    renderer,
    vendor,
    unmaskedRenderer: null,
    unmaskedVendor: null,
    rendererSource: 'masked',
    maxTextureSize,
    extensions
  };
  if (ext) {
    try {
      out.unmaskedRenderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      out.unmaskedVendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
      out.rendererSource = 'unmasked';
    } catch {
      /* leave masked values */
    }
  }
  return out;
}

/**
 * Probe WebGPU adapter info. Never rejects.
 * A probe error returns { available: true, error } so the scorer can mark the
 * WebGPU check unknown instead of treating it as "no adapter".
 */
export async function probeWebGPU(nav = globalThis.navigator) {
  try {
    if (!nav) return { available: true, error: 'no-navigator' };
    const gpu = nav.gpu;
    if (!gpu) return { available: false };
    if (typeof gpu.requestAdapter !== 'function') {
      return { available: true, error: 'requestAdapter is not a function' };
    }
    const adapter = await gpu.requestAdapter();
    if (!adapter) return { available: true, adapter: null };

    let info = adapter.info;
    if (!info && typeof adapter.requestAdapterInfo === 'function') {
      try {
        const pending = adapter.requestAdapterInfo();
        info = pending && typeof pending.then === 'function' ? await pending : null;
      } catch {
        info = null;
      }
    }
    return {
      available: true,
      vendor: info?.vendor ?? '',
      architecture: info?.architecture ?? '',
      device: info?.device ?? '',
      description: info?.description ?? '',
      fallback: adapter.isFallbackAdapter === true || info?.isFallbackAdapter === true
    };
  } catch (e) {
    return { available: true, error: String(e) };
  }
}

function lowEntropy(uad) {
  const brands = uad.brands;
  return {
    brands: Array.isArray(brands) ? brands.slice() : [],
    mobile: uad.mobile === true,
    platform: typeof uad.platform === 'string' ? uad.platform : ''
  };
}

/** Low-entropy UA-CH (synchronous). Never throws; null when unavailable. */
export function probeUADataSync(nav = globalThis.navigator) {
  try {
    const uad = nav?.userAgentData;
    if (!uad) return null;
    return lowEntropy(uad);
  } catch (e) {
    return { brands: [], mobile: false, platform: '', error: String(e) };
  }
}

/** High-entropy UA-CH (async). Never rejects. */
export async function probeUAData(nav = globalThis.navigator) {
  let uad;
  let base;
  try {
    uad = nav?.userAgentData;
    if (!uad) return null;
    base = lowEntropy(uad);
  } catch (e) {
    return { brands: [], mobile: false, platform: '', error: String(e) };
  }

  let request;
  try {
    request = uad.getHighEntropyValues;
  } catch (e) {
    return { ...base, error: String(e) };
  }
  if (typeof request !== 'function') return base;

  try {
    const pending = request.call(uad, HIGH_ENTROPY_HINTS.slice());
    if (!pending || typeof pending.then !== 'function') {
      return { ...base, error: 'getHighEntropyValues did not return a promise' };
    }
    const high = await pending;
    if (!high || typeof high !== 'object') {
      return { ...base, error: 'getHighEntropyValues resolved to a non-object' };
    }
    return { ...base, ...high };
  } catch (e) {
    return { ...base, error: String(e) };
  }
}
