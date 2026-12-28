/**
 * browser-vm-detect — client-side VM detection for the browser.
 *
 * Public API:
 *   detect(options)            async full check (WebGL + WebGPU + UA-CH)
 *   detectSync(options)        sync subset (WebGL + basic navigator/screen/window)
 *   score(snapshot, options)   pure scoring over a collected snapshot or logger JSON
 *   collectFromBrowser(env)    raw browser snapshot (async)
 *   collectFromBrowserSync()   sync subset snapshot
 *   fromLogger(loggerJson)     normalize a tools/logger.html sample
 *   runTimingTest(options)     optional worker timing measurement
 *   parseList / lookupIp       optional server-side IP list helper
 */

import { collectFromBrowser, collectFromBrowserSync } from './collect.js';
import { score, normalizeSnapshot } from './score.js';
import { checkSpoofing } from './spoofing.js';
import { runTimingTest, median, workerSource } from './timing.js';
import { parseList, parseCidr, lookupIp } from './network.js';
import { DEFAULT_WEIGHTS, mergeWeights } from './weights.js';
import { fromLogger } from './from-logger.js';

const VERSION = '0.1.0-beta.0';

/**
 * Full detection. Collects a snapshot from the browser (or uses options.snapshot),
 * optionally runs the deep timing test, then scores.
 *
 * @param {object} [options]
 * @param {object} [options.env] browser globals (defaults to globalThis)
 * @param {object} [options.snapshot] pre-built snapshot; skips collection
 * @param {boolean} [options.deep] run the worker timing test (default false)
 * @param {object} [options.timing] runTimingTest options
 * @param {object} [options.weights] partial weights override
 * @param {object} [options.network] server-side IP list result: { listed, source?, matchedCidr? }
 * @param {string} [options.ip] client IP + options.ipList for direct lookup (server-side)
 * @param {object} [options.ipList] parsed list from parseList()
 * @returns {Promise<object>} result. Never rejects because of a failed probe.
 */
export async function detect(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let snapshot;
  try {
    snapshot = opts.snapshot ? { ...opts.snapshot } : await collectFromBrowser(opts.env ?? globalThis);
  } catch {
    // Collection is written never to throw; this keeps detect() settling even
    // for a hostile getter or patched browser global. Empty data = all unknown.
    snapshot = {};
  }
  if (opts.deep && !snapshot.timing) {
    try {
      snapshot.timing = await runTimingTest(opts.timing);
    } catch (e) {
      snapshot.timing = { available: false, reason: 'worker-error', error: String(e), ratio: null };
    }
  }
  return score(snapshot, opts);
}

/**
 * Synchronous detection without WebGPU or high-entropy UA-CH.
 * Faster, but weaker; prefer detect() when you can await.
 */
export function detectSync(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let snapshot;
  try {
    snapshot = opts.snapshot ? { ...opts.snapshot } : collectFromBrowserSync(opts.env ?? globalThis);
  } catch {
    snapshot = {};
  }
  return score(snapshot, opts);
}

export {
  score,
  normalizeSnapshot,
  collectFromBrowser,
  collectFromBrowserSync,
  fromLogger,
  checkSpoofing,
  runTimingTest,
  median,
  workerSource,
  parseList,
  parseCidr,
  lookupIp,
  DEFAULT_WEIGHTS,
  mergeWeights,
  VERSION
};

export default { detect, detectSync, score, VERSION };
