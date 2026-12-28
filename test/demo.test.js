import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { buildDemoHtml, bundleSource } from '../tools/build-demo.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** Run the demo's inline bundle script in a sandbox with a fake window. */
function loadDemoApi() {
  const html = readFileSync(join(root, 'demo.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2, 'demo.html should have the bundle script and the UI script');
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.runInNewContext(scripts[0], sandbox);
  return { api: sandbox.window.VmDetectLite, scripts, html };
}

test('demo.html on disk matches the bundle built from src/ and weights.json', () => {
  const onDisk = readFileSync(join(root, 'demo.html'), 'utf8');
  assert.equal(onDisk, buildDemoHtml(), 'demo.html is stale — run `npm run build:demo` (node tools/build-demo.mjs)');
  assert.equal(onDisk.includes('/*__BUNDLE__*/'), false);
  assert.equal(onDisk.includes('__VERSION__'), false);
  assert.ok(onDisk.includes(`demo v${pkg.version}`));
  // The bundle must be self-contained: no import/export statements left inside the inline script.
  const bundle = bundleSource();
  assert.equal(/^\s*(?:import|export)\s/m.test(bundle), false);
  assert.equal(/from\s+['"]\.\.?\//.test(bundle), false);
});

test('demo.html UI script has no copied detection logic', () => {
  const { scripts } = loadDemoApi();
  const ui = scripts[1];
  for (const rule of ['VMware', 'VirtualBox', 'SwiftShader', 'llvmpipe', 'Basic Render', 'hyper-v', 'webglHardwareOnly']) {
    assert.equal(ui.includes(rule), false, `UI script should not contain detection rule text: ${rule}`);
  }
  // UI script must be syntactically valid.
  assert.doesNotThrow(() => new vm.Script(ui));
});

test('inline bundle exposes the real package API in a browser-like global', () => {
  const { api } = loadDemoApi();
  assert.ok(api, 'window.VmDetectLite should be defined');
  for (const name of ['detect', 'detectSync', 'score', 'normalizeSnapshot', 'fromLogger', 'parseList', 'lookupIp', 'DEFAULT_WEIGHTS', 'VERSION']) {
    assert.ok(name in api, `missing export: ${name}`);
  }
  assert.equal(api.VERSION, pkg.version);
  assert.equal(api.DEFAULT_WEIGHTS.version, pkg.version);
});

test('inline bundle scores fixtures the same way as the package source', async () => {
  const { api } = loadDemoApi();
  const { score } = await import('../src/index.js');

  const C = JSON.parse(readFileSync(join(root, 'test/fixtures/vm-c-edge159-3d-on-gpu-blocklist-ignored.json'), 'utf8'));
  const E = JSON.parse(readFileSync(join(root, 'test/fixtures/real-e-edge159-laptop.json'), 'utf8'));
  const A = JSON.parse(readFileSync(join(root, 'test/fixtures/vm-a-edge145-3d-off.json'), 'utf8'));

  for (const sample of [A, C, E]) {
    const bundled = api.score(sample);
    const source = score(sample);
    assert.equal(bundled.verdict, source.verdict);
    assert.equal(bundled.score, source.score);
    // JSON round-trip: the bundle runs in another vm realm, so prototypes differ.
    const plain = (v) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(bundled.reasons), plain(source.reasons));
    assert.deepEqual(plain(bundled.checks), plain(source.checks));
    assert.equal(bundled.spoofing, source.spoofing);
  }
  assert.equal(api.score(C).verdict, 'vm');
  assert.equal(api.score(A).verdict, 'unsure');
  assert.equal(api.score(E).verdict, 'real');
});

test('inline bundle detect() works with an injected snapshot (no DOM needed)', async () => {
  const { api } = loadDemoApi();
  const C = JSON.parse(readFileSync(join(root, 'test/fixtures/vm-c-edge159-3d-on-gpu-blocklist-ignored.json'), 'utf8'));
  const result = await api.detect({ snapshot: C });
  assert.equal(result.verdict, 'vm');
  assert.equal(result.score, 5);
  assert.equal(result.checks['hard.vm_gpu_renderer'], 'hit');
  const sync = api.detectSync({ snapshot: C });
  assert.equal(sync.verdict, 'vm');
});
