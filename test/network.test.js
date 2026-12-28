import test from 'node:test';
import assert from 'node:assert/strict';

import { parseList, parseCidr, lookupIp, median, workerSource, runTimingTest } from '../src/index.js';

test('parseList: CIDR, bare IP, IPv6, comments, blanks, garbage', () => {
  const list = parseList(`
    # test list
    203.0.113.0/24
    198.51.100.7
    10.0.0.0/8   # trailing comment

    2001:db8::/32
    not-an-ip
    999.1.1.1/24
    192.0.2.0/33
  `);
  assert.equal(list.v4.length, 3);
  assert.equal(list.v6.length, 1);
  assert.equal(list.invalid, 3);
});

test('lookupIp: IPv4 inside, outside, boundaries', () => {
  const list = parseList('203.0.113.0/24\n198.51.100.7\n10.0.0.0/8');
  assert.deepEqual(lookupIp('203.0.113.1', list), { listed: true, cidr: '203.0.113.0/24', valid: true });
  assert.deepEqual(lookupIp('203.0.113.255', list), { listed: true, cidr: '203.0.113.0/24', valid: true });
  assert.equal(lookupIp('203.0.114.0', list).listed, false);
  assert.equal(lookupIp('198.51.100.7', list).listed, true);
  assert.equal(lookupIp('198.51.100.8', list).listed, false);
  assert.equal(lookupIp('10.255.255.255', list).listed, true);
  assert.equal(lookupIp('11.0.0.0', list).listed, false);
  assert.deepEqual(lookupIp('not-an-ip', list), { listed: false, cidr: null, valid: false });
});

test('lookupIp: IPv6 inside/outside and embedded IPv4', () => {
  const list = parseList('2001:db8::/32\n::ffff:192.0.2.0/120');
  assert.equal(lookupIp('2001:db8:1:2::5', list).listed, true);
  assert.equal(lookupIp('2001:db9::1', list).listed, false);
  assert.equal(lookupIp('::1', list).listed, false);
  assert.equal(lookupIp('2001:DB8::', list).listed, true);
  assert.equal(lookupIp('::ffff:192.0.2.55', list).listed, true);
  assert.equal(lookupIp('::ffff:198.51.100.55', list).listed, false);
});

test('lookupIp: /0 matches everything of that family', () => {
  const list = parseList('0.0.0.0/0');
  assert.equal(lookupIp('1.2.3.4', list).listed, true);
  assert.equal(lookupIp('255.255.255.255', list).listed, true);
});

test('parseCidr rejects invalid input', () => {
  assert.equal(parseCidr(''), null);
  assert.equal(parseCidr('300.0.0.1/24'), null);
  assert.equal(parseCidr('1.2.3/24'), null);
  assert.equal(parseCidr('1.2.3.4/-1'), null);
  assert.equal(parseCidr('2001:db8:::1/64'), null);
  assert.ok(parseCidr('1.2.3.4'));
});

test('median', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([1, NaN, 5]), 3);
});

test('workerSource is syntactically valid JS', () => {
  assert.doesNotThrow(() => new Function(workerSource()));
  assert.match(workerSource(), /OffscreenCanvas/);
});

test('runTimingTest without workers resolves unavailable', async () => {
  const origWorker = globalThis.Worker;
  try {
    globalThis.Worker = undefined;
    const r = await runTimingTest();
    assert.equal(r.available, false);
    assert.equal(r.ratio, null);
    assert.equal(r.reason, 'worker-unavailable');
  } finally {
    globalThis.Worker = origWorker;
  }
});

test('lookupIp: overlapping and nested IPv4 ranges still match (regression)', () => {
  for (const text of ['10.0.0.0/8\n10.1.0.0/16', '10.1.0.0/16\n10.0.0.0/8', '10.0.0.0/24\n10.0.0.0/8\n10.0.0.0/16']) {
    const list = parseList(text);
    assert.equal(lookupIp('10.2.0.1', list).listed, true, text);
    assert.equal(lookupIp('10.255.255.255', list).listed, true, text);
    assert.equal(lookupIp('10.0.0.0', list).listed, true, text);
    assert.equal(lookupIp('10.1.255.255', list).listed, true, text);
    assert.equal(lookupIp('9.255.255.255', list).listed, false, text);
    assert.equal(lookupIp('11.0.0.0', list).listed, false, text);
  }
  const list = parseList('10.0.0.0/8\n10.1.0.0/16');
  // A covering range must be reported, not the narrower range that hides it.
  assert.equal(lookupIp('10.2.0.1', list).cidr, '10.0.0.0/8');
});

test('lookupIp: overlapping IPv6 ranges still match (regression)', () => {
  for (const text of ['2001:db8::/32\n2001:db8:1::/48', '2001:db8:1::/48\n2001:db8::/32']) {
    const list = parseList(text);
    assert.equal(lookupIp('2001:db8:2::1', list).listed, true, text);
    assert.equal(lookupIp('2001:db8:ffff:ffff:ffff:ffff:ffff:ffff', list).listed, true, text);
    assert.equal(lookupIp('2001:db9::1', list).listed, false, text);
  }
});

test('lookupIp: matches a brute-force union on randomized overlapping lists (regression)', () => {
  let seed = 0x12345678;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const ipOf = (v) => [24, 16, 8, 0].map((shift) => (v >>> shift) & 255).join('.');
  const prefixes = [8, 12, 16, 18, 20, 22, 24, 28];
  for (let round = 0; round < 200; round++) {
    const lines = [];
    const ranges = [];
    const count = 2 + Math.floor(rnd() * 10);
    for (let i = 0; i < count; i++) {
      const base = ((10 << 24) + Math.floor(rnd() * 0xffff) * 256 + Math.floor(rnd() * 4) * 64) >>> 0;
      const prefix = prefixes[Math.floor(rnd() * prefixes.length)];
      const size = 2 ** (32 - prefix);
      const start = Math.floor(base / size) * size;
      lines.push(`${ipOf(start)}/${prefix}`);
      ranges.push([start, start + size - 1]);
    }
    const list = parseList(lines.join('\n'));
    for (let q = 0; q < 30; q++) {
      const v = ((10 << 24) + Math.floor(rnd() * 0xffff) * 256 + Math.floor(rnd() * 256)) >>> 0;
      const expected = ranges.some(([a, b]) => v >= a && v <= b);
      const got = lookupIp(ipOf(v), list).listed;
      assert.equal(got, expected, `round ${round}, ip ${ipOf(v)}, list ${lines.join(', ')}`);
    }
  }
});

test('median: non-array input returns null instead of throwing (regression)', () => {
  for (const value of [5, 'abc', {}, true, null, undefined, Symbol('x'), () => 1]) {
    assert.equal(median(value), null);
  }
  assert.equal(median([1, 3, 5]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('runTimingTest: a bad Worker resolves unavailable and never throws (regression)', async () => {
  const origWorker = globalThis.Worker;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let behavior = () => {};
  class FakeWorker {
    constructor() {}
    postMessage() {
      behavior(this);
    }
    terminate() {}
  }
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  globalThis.Worker = FakeWorker;

  const cases = [
    ['postMessage throws', () => { throw new Error('post boom'); }, (r) => r.available === false && /post boom/.test(r.error)],
    ['onmessage(undefined)', (w) => setTimeout(() => w.onmessage(undefined), 1), (r) => r.available === false],
    ['data null', (w) => setTimeout(() => w.onmessage({ data: null }), 1), (r) => r.available === false],
    ['ratios is a number', (w) => setTimeout(() => w.onmessage({ data: { ratios: 5 } }), 1), (r) => r.available === false],
    ['ratios is a string', (w) => setTimeout(() => w.onmessage({ data: { ratios: 'abc' } }), 1), (r) => r.available === false],
    [
      'valid ratios with junk entries',
      (w) => setTimeout(() => w.onmessage({ data: { ratios: [1, 'x', null, NaN, Infinity, 3, 5], rounds: 7, gl: 5 } }), 1),
      (r) => r.available === true && r.ratio === 3 && JSON.stringify(r.ratios) === '[1,3,5]'
    ],
    ['onerror', (w) => setTimeout(() => w.onerror(new Error('worker died')), 1), (r) => r.available === false && r.reason === 'worker-error'],
    ['never responds', () => {}, (r) => r.available === false && r.reason === 'timeout']
  ];

  try {
    for (const [name, fn, ok] of cases) {
      behavior = fn;
      const r = await runTimingTest({ timeoutMs: 30 });
      assert.equal(ok(r), true, `${name}: ${JSON.stringify(r)}`);
    }
    globalThis.Worker = class {
      constructor() {
        throw new Error('ctor boom');
      }
    };
    const ctor = await runTimingTest({ timeoutMs: 30 });
    assert.equal(ctor.available, false);
    assert.equal(ctor.reason, 'worker-construct-failed');
  } finally {
    globalThis.Worker = origWorker;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});
