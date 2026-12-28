/**
 * Adapter for samples collected by tools/logger.html ("vm-logger/1").
 * The logger already emits the snapshot shape, so this mainly fills derived
 * fields (physicalWidth/Height, defaults) and drops metadata plus legacy
 * `voices` / `devices` fields, which are not part of a snapshot in this version.
 */

import { normalizeSnapshot } from './score.js';

export function fromLogger(loggerJson) {
  const raw = loggerJson && typeof loggerJson === 'object' ? loggerJson : {};
  return normalizeSnapshot({
    ...raw,
    label: typeof raw.label === 'string' ? raw.label : null
  });
}
