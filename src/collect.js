/**
 * Collect a raw snapshot from the browser. Every API is optional and guarded,
 * so this works in bare Node too (returning mostly empty fields). Probes never
 * reject or hang collection.
 */

import { probeWebGL, probeWebGLHardwareOnly, probeWebGPU, probeUADataSync, probeUAData } from './gpu.js';

const SCHEMA = 'vm-detect/1';

function tryGet(fn, fallback = null) {
  try {
    const v = fn();
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

function read(obj, key) {
  try {
    return obj == null ? undefined : obj[key];
  } catch {
    return undefined;
  }
}

function num(v) {
  return typeof v === 'number' ? v : null;
}

function languagesOf(nav) {
  const raw = read(nav, 'languages');
  if (Array.isArray(raw)) {
    try {
      return raw.slice();
    } catch {
      return [];
    }
  }
  const one = read(nav, 'language');
  return typeof one === 'string' ? [one] : [];
}

function baseFields(env) {
  const nav = read(env, 'navigator') ?? {};
  const scr = read(env, 'screen') ?? {};
  const winRaw = read(env, 'window');
  const win = winRaw ?? env ?? {};
  const docRaw = read(env, 'document');
  // null (not undefined) so the probes do not fall back to globalThis.document.
  const doc = docRaw === undefined ? null : docRaw;

  const dprRaw = read(win, 'devicePixelRatio');
  const dpr = typeof dprRaw === 'number' && dprRaw > 0 ? dprRaw : 1;
  const width = num(read(scr, 'width'));
  const height = num(read(scr, 'height'));
  const secure = read(env, 'isSecureContext');

  return {
    schema: SCHEMA,
    collectedAt: new Date().toISOString(),
    secureContext: typeof secure === 'boolean' ? secure : null,
    userAgent: typeof read(nav, 'userAgent') === 'string' ? read(nav, 'userAgent') : '',
    platform: typeof read(nav, 'platform') === 'string' ? read(nav, 'platform') : '',
    languages: languagesOf(nav),
    timezone: tryGet(() => Intl.DateTimeFormat().resolvedOptions().timeZone, null),
    hardwareConcurrency: num(read(nav, 'hardwareConcurrency')),
    deviceMemory: num(read(nav, 'deviceMemory')),
    webdriver: read(nav, 'webdriver') === true,
    maxTouchPoints: num(read(nav, 'maxTouchPoints')),
    screen: {
      width,
      height,
      availWidth: num(read(scr, 'availWidth')),
      availHeight: num(read(scr, 'availHeight')),
      colorDepth: num(read(scr, 'colorDepth'))
    },
    window: {
      outerWidth: num(read(win, 'outerWidth')),
      outerHeight: num(read(win, 'outerHeight')),
      innerWidth: num(read(win, 'innerWidth')),
      innerHeight: num(read(win, 'innerHeight')),
      devicePixelRatio: dpr
    },
    physicalWidth: width != null ? Math.round(width * dpr) : null,
    physicalHeight: height != null ? Math.round(height * dpr) : null,
    webglHardwareOnly: probeWebGLHardwareOnly(doc),
    webgl2: probeWebGL('webgl2', doc),
    webgl1: probeWebGL('webgl', doc)
  };
}

function safeBaseFields(env) {
  try {
    return baseFields(env);
  } catch {
    // Last-resort snapshot: no API data, so every affected check stays unknown.
    return baseFields(null);
  }
}

/** Synchronous subset: WebGL + basic navigator/screen/window + low-entropy UA-CH. */
export function collectFromBrowserSync(env = globalThis) {
  const navRaw = read(env, 'navigator');
  const nav = navRaw === undefined ? null : navRaw;
  return {
    ...safeBaseFields(env),
    webgpu: null,
    uaData: probeUADataSync(nav)
  };
}

/**
 * Full snapshot: adds WebGPU and high-entropy UA-CH. Never rejects because of
 * a probe; a failed probe is recorded as an error on that field.
 * @param {object} [env] defaults to globalThis
 */
export async function collectFromBrowser(env = globalThis) {
  const base = safeBaseFields(env);
  const navRaw = read(env, 'navigator');
  const nav = navRaw === undefined ? null : navRaw;
  let webgpu;
  let uaData;
  try {
    [webgpu, uaData] = await Promise.all([probeWebGPU(nav), probeUAData(nav)]);
  } catch (e) {
    // Both probes are written never to reject; this is a final safety net.
    webgpu = { available: true, error: String(e) };
    uaData = { brands: [], mobile: false, platform: '', error: String(e) };
  }
  return { ...base, webgpu, uaData };
}
