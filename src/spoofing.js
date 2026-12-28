/**
 * Consistency checks. A mismatch suggests spoofing/tampering, which is NOT
 * the same thing as being a VM, so this never feeds the VM verdict.
 *
 * Privacy-hardened browsers (Brave, Firefox RFP, Tor Browser, some extensions)
 * can also trip these checks. Treat "yes" as a hint, not proof.
 */

import {
  vendorFamily,
  webgpuFamily,
  platformFamily,
  uachPlatformFamily,
  uaChromeMajor,
  uachChromeMajor,
  HEADLESS_UA
} from './patterns.js';

function glRenderer(v) {
  return v?.unmaskedRenderer || v?.renderer || null;
}

function glVendor(v) {
  return v?.unmaskedVendor || v?.vendor || null;
}

function compareFamilies(a, b) {
  // google is the ANGLE wrapper; virtual families are handled by the VM tier.
  const skip = new Set([null, undefined, 'google', 'vmware', 'virtualbox', 'parallels', 'qxl', 'virtio', 'bochs', 'xen']);
  if (skip.has(a) || skip.has(b)) return 'unknown';
  return a === b ? 'match' : 'mismatch';
}

/**
 * @param {object} s normalized snapshot
 * @returns {{ spoofing: 'yes'|'no'|'unknown', spoofingReasons: Array<{id:string,label:string,detail:string}> }}
 */
export function checkSpoofing(s) {
  const reasons = [];
  const flag = (id, label, detail) => reasons.push({ id, label, detail });
  let executed = 0;

  // 1. WebGL vendor vs WebGL renderer (catches hand-edited renderer strings).
  for (const key of ['webgl2', 'webgl1']) {
    const gl = s[key];
    if (!gl || !gl.available) continue;
    const vf = vendorFamily(glVendor(gl));
    const rf = vendorFamily(glRenderer(gl));
    const verdict = compareFamilies(vf, rf);
    if (verdict === 'unknown') continue;
    executed++;
    if (verdict === 'mismatch') {
      flag('webgl_vendor_renderer', 'WebGL vendor and renderer disagree', `${key}: vendor looks like ${vf}, renderer looks like ${rf}`);
    }
  }

  // 2. WebGL vs WebGPU adapter vendor.
  if (s.webgpu && s.webgpu.available && !s.webgpu.error) {
    const wf = webgpuFamily(s.webgpu.vendor);
    for (const key of ['webgl2', 'webgl1']) {
      const gl = s[key];
      if (!gl || !gl.available) continue;
      const gf = vendorFamily(glVendor(gl));
      const verdict = compareFamilies(gf, wf);
      if (verdict === 'unknown') continue;
      executed++;
      if (verdict === 'mismatch') {
        flag('webgl_webgpu_vendor', 'WebGL and WebGPU report different GPU vendors', `${key}: WebGL looks like ${gf}, WebGPU vendor is ${JSON.stringify(s.webgpu.vendor)} (${wf})`);
      }
      break;
    }
  }

  // 3. UA platform vs UA-CH platform.
  const pf = platformFamily(s.platform);
  const uf = uachPlatformFamily(s.uaData?.platform);
  if (pf && uf) {
    executed++;
    const androidOnLinux = uf === 'android' && pf === 'linux'; // Android reports navigator.platform "Linux armv8l"
    if (pf !== uf && !androidOnLinux) {
      flag('platform_uach', 'navigator.platform and UA-CH platform disagree', `navigator.platform ${JSON.stringify(s.platform)} (${pf}) vs UA-CH ${JSON.stringify(s.uaData.platform)} (${uf})`);
    }
  }

  // 4. UA Chrome major vs UA-CH Chrome major. Skipped for HeadlessChrome.
  if (typeof s.userAgent === 'string' && !HEADLESS_UA.test(s.userAgent)) {
    const um = uaChromeMajor(s.userAgent);
    const cm = uachChromeMajor(s.uaData?.fullVersionList);
    if (um != null && cm != null) {
      executed++;
      if (um !== cm) {
        flag('ua_uach_version', 'User-Agent Chrome version and UA-CH version disagree', `UA Chrome/${um} vs UA-CH Chrome/${cm}`);
      }
    }
  }

  return {
    spoofing: reasons.length ? 'yes' : executed > 0 ? 'no' : 'unknown',
    spoofingReasons: reasons
  };
}
