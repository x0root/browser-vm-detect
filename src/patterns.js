/**
 * Classification patterns. Kept in one place so tuning the model is a
 * weights.json change, and tuning the *names* is a change here.
 */

/**
 * Hard tier: virtual GPU names. Strong evidence when present on an
 * untampered VM, but no match proves nothing (and these strings are easy
 * to spoof). "Basic Render" / "Standard VGA" are deliberately NOT here.
 */
export const VIRTUAL_GPU =
  /vmware|svga3d|virtualbox|parallels|virgl|qxl|paravirtual|virtio|bochs|hyper-v|innotek|oracle vm|vbox/i;

/** Hard tier: vendor strings that only appear on virtual adapters. */
export const VIRTUAL_VENDOR = /vmware|parallels|virtualbox|innotek|xen|qemu|bochs|red hat|virtio|oracle/i;

/**
 * Medium tier: software rendering / no hardware acceleration.
 * Real PCs with missing drivers can land here too, so it can reach
 * "unsure" on its own but never "vm".
 */
export const SOFTWARE_GPU =
  /swiftshader|llvmpipe|softpipe|software rasterizer|basic render|basic display|microsoft basic|mesa offscreen|offscreen/i;

/** Medium tier: generic adapter strings that also appear on real PCs missing drivers. */
export const GENERIC_VGA = /standard vga|generic vga|standard display adapter|vgasave/i;

export const HEADLESS_UA = /HeadlessChrome/i;

const TINY_SCREENS = new Set(['800x600', '1024x768', '640x480']);

export function isTinyScreen(width, height) {
  return TINY_SCREENS.has(`${width}x${height}`);
}

const FAMILY_ORDER = [
  ['vmware', /vmware|svga3d/i],
  ['virtualbox', /virtualbox|vbox/i],
  ['parallels', /parallels/i],
  ['qxl', /qxl|red hat/i],
  ['virtio', /virtio|virgl/i],
  ['bochs', /bochs/i],
  ['xen', /xen\b/i],
  ['intel', /intel/i],
  ['nvidia', /nvidia|geforce|quadro|\brtx\b|\bgtx\b/i],
  ['amd', /amd\b|radeon|\bati\b/i],
  ['apple', /apple|\bmetal\b/i],
  ['qualcomm', /qualcomm|adreno/i],
  ['arm', /\barm\b|\bmali\b/i],
  ['microsoft', /microsoft|\bwarp\b/i],
  ['google', /google/i]
];

/**
 * Map a GPU vendor/renderer string to a vendor family.
 * Returns null when nothing recognizable is found.
 * "google" is the ANGLE wrapper and is never used for mismatch checks.
 */
export function vendorFamily(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  for (const [family, re] of FAMILY_ORDER) {
    if (re.test(input)) return family;
  }
  return null;
}

/** Map a webgpu adapter vendor string ("intel", "nvidia", ...) to the same families. */
export function webgpuFamily(input) {
  return vendorFamily(typeof input === 'string' ? input : '');
}

const PLATFORM_MAP = [
  ['windows', /^win/i],
  ['macos', /^mac/i],
  ['android', /android/i],
  ['ios', /iphone|ipad|ipod/i],
  ['chromeos', /cros/i],
  ['linux', /linux/i]
];

/** Map navigator.platform or UA-CH platform to a coarse family. */
export function platformFamily(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  for (const [family, re] of PLATFORM_MAP) {
    if (re.test(input)) return family;
  }
  return null;
}

/** Map a UA-CH platform value ("Windows", "macOS", "Android", "Chrome OS", "Linux", "iOS"). */
export function uachPlatformFamily(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const v = input.toLowerCase();
  if (v.includes('win')) return 'windows';
  if (v.includes('mac')) return 'macos';
  if (v.includes('android')) return 'android';
  if (v.includes('ios')) return 'ios';
  if (v.includes('chrome')) return 'chromeos';
  if (v.includes('linux')) return 'linux';
  return null;
}

export function majorVersion(version) {
  if (typeof version !== 'string') return null;
  const m = version.match(/^(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Extract the Chrome/Chromium major from a UA string. Null for HeadlessChrome. */
export function uaChromeMajor(ua) {
  if (typeof ua !== 'string' || HEADLESS_UA.test(ua)) return null;
  const m = ua.match(/(?:Chrome|Chromium)\/(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Extract a major version from UA-CH fullVersionList for the Chrome/Chromium brand. */
export function uachChromeMajor(fullVersionList) {
  if (!Array.isArray(fullVersionList)) return null;
  for (const entry of fullVersionList) {
    if (!entry || typeof entry.brand !== 'string') continue;
    if (entry.brand === 'Google Chrome' || entry.brand === 'Chromium') {
      return majorVersion(String(entry.version ?? ''));
    }
  }
  return null;
}
