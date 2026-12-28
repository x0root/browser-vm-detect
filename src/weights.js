import defaults from '../weights.json' with { type: 'json' };

/** Default weights, as shipped in weights.json. Treat as read-only. */
export const DEFAULT_WEIGHTS = defaults;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep-clone JSON-like values without ever writing through __proto__. */
function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = cloneValue(child);
  }
  return out;
}

function deepMerge(base, override) {
  const out = cloneValue(base);
  for (const [key, value] of Object.entries(override || {})) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (isObject(value) && isObject(out[key])) out[key] = deepMerge(out[key], value);
    else out[key] = cloneValue(value);
  }
  return out;
}

/**
 * Merge a partial weights override over the defaults (e.g. for tuning).
 * Nested objects (thresholds, tierCaps, checks, timing, network) merge per key.
 * Always returns a deep clone: editing the result never mutates `base`.
 */
export function mergeWeights(base, override) {
  return deepMerge(isObject(base) ? base : DEFAULT_WEIGHTS, override);
}

export function checkWeight(weights, id) {
  const c = weights?.checks?.[id];
  return c && typeof c.weight === 'number' ? c : null;
}
