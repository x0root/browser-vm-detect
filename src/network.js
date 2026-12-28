/**
 * Optional server-side helper: match an IP against a list of CIDR ranges
 * (for example X4BNet's lists_vpn, MIT licensed). The list includes VPNs as
 * well as datacenter/hosting ranges, so treat a hit as a weak signal only.
 *
 * Pure functions, no Node built-ins: works in Node, Workers, and browsers.
 */

function ipv4ToBigInt(ip) {
  const parts = String(ip).trim().split('.');
  if (parts.length !== 4) return null;
  let out = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out = (out << 8n) | BigInt(n);
  }
  return out;
}

function ipv6ToBigInt(ip) {
  let text = String(ip).trim().toLowerCase();
  if (text.includes('%')) text = text.split('%')[0];
  if (!text.includes(':')) return null;

  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4)
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4ToBigInt(tail);
    if (v4 == null) return null;
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length > 7) return null;
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  if (groups.length !== 8) return null;

  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out = (out << 16n) | BigInt(parseInt(g, 16));
  }
  return out;
}

function parseIp(ip) {
  const text = String(ip ?? '').trim();
  if (text.includes(':')) {
    const v = ipv6ToBigInt(text);
    return v == null ? null : { family: 'v6', value: v };
  }
  const v = ipv4ToBigInt(text);
  return v == null ? null : { family: 'v4', value: v };
}

function rangeFrom(family, value, prefix, cidr) {
  const bits = family === 'v4' ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  const hostBits = BigInt(bits - prefix);
  const start = (value >> hostBits) << hostBits;
  const end = start + ((1n << hostBits) - 1n);
  return { family, cidr, start, end };
}

/** Parse "ip/prefix" or a bare IP into a range entry. Null when invalid. */
export function parseCidr(text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return null;
  const [ipPart, prefixPart] = cleaned.split('/');
  const parsed = parseIp(ipPart);
  if (!parsed) return null;
  const bits = parsed.family === 'v4' ? 32 : 128;
  let prefix = bits;
  if (prefixPart !== undefined) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    prefix = Number(prefixPart);
  }
  return rangeFrom(parsed.family, parsed.value, prefix, cleaned);
}

/**
 * Parse a newline-separated CIDR list (comments with # allowed).
 * @returns {{ v4: Array, v6: Array, count: number }}
 */
export function parseList(text) {
  const v4 = [];
  const v6 = [];
  let invalid = 0;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line || /\s/.test(line)) continue;
    const entry = parseCidr(line);
    if (!entry) {
      invalid++;
      continue;
    }
    (entry.family === 'v4' ? v4 : v6).push(entry);
  }
  const cmp = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  v4.sort(cmp);
  v6.sort(cmp);
  return { v4, v6, count: v4.length + v6.length, invalid };
}

// Sorted entries -> prefix maximum of `end` for each index. Cached per array.
// The prefix max is non-decreasing, so a covering range can be found with two
// binary searches even when ranges overlap or nest.
const PREFIX_MAX = new WeakMap();

function prefixMaxEnds(entries) {
  let maxes = PREFIX_MAX.get(entries);
  if (maxes && maxes.length === entries.length) return maxes;
  maxes = new Array(entries.length);
  let max = null;
  for (let i = 0; i < entries.length; i++) {
    const end = entries[i].end;
    if (max === null || end > max) max = end;
    maxes[i] = max;
  }
  PREFIX_MAX.set(entries, maxes);
  return maxes;
}

function find(entries, value) {
  if (!entries.length) return null;

  // Last entry whose start is <= value.
  let lo = 0;
  let hi = entries.length - 1;
  let last = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].start <= value) {
      last = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (last < 0) return null;

  // Does any entry up to `last` end at or after value?
  const maxes = prefixMaxEnds(entries);
  if (maxes[last] < value) return null;

  // First index whose prefix max reaches value: that entry itself covers it.
  let left = 0;
  let right = last;
  while (left < right) {
    const mid = (left + right) >> 1;
    if (maxes[mid] >= value) right = mid;
    else left = mid + 1;
  }
  return entries[left];
}

/**
 * Look up an IP in a parsed list.
 * @returns {{ listed: boolean, cidr: string|null, valid: boolean }}
 */
export function lookupIp(ip, list) {
  const parsed = parseIp(ip);
  if (!parsed) return { listed: false, cidr: null, valid: false };
  if (!list || (parsed.family === 'v4' ? !Array.isArray(list.v4) : !Array.isArray(list.v6))) {
    return { listed: false, cidr: null, valid: true };
  }
  const entries = parsed.family === 'v4' ? list.v4 : list.v6;
  const hit = find(entries, parsed.value);
  return { listed: Boolean(hit), cidr: hit ? hit.cidr : null, valid: true };
}
