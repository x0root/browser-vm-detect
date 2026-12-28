# browser-vm-detect

Client-side **VM detection for the browser**. Zero dependencies, ESM, MIT. **Version: `0.1.0`.**

Instant checks first (weighted log-odds, not "any two reasons"), optional deep timing test in a Web Worker, optional server-side IP list helper. Consistency mismatches are reported in a **separate `spoofing` field** and never change the VM verdict.

> **Accuracy status: early release with hand-seeded weights, tested on one VM and one laptop.** Only VMware Workstation (Windows 11 guest, Edge) was tested for real. Nothing here has been measured on 300 real devices. The model exists so you can collect samples and tune it; do not present its verdict as ground truth. See [Accuracy and evaluation](#accuracy-and-evaluation).

## Install

```sh
npm install browser-vm-detect     # installs the latest stable release (0.1.0)
```

Releases are published to npm under the default `latest` dist-tag. The source lives at [x0root/browser-vm-detect](https://github.com/x0root/browser-vm-detect).

## Demo

**Try it live:** [vm-detect.netlify.app](https://vm-detect.netlify.app/) — opens in your browser, nothing to install, runs entirely on your device.

Open [`demo.html`](demo.html) directly from disk (double-click it, or `file://` in a browser). No server, no build step, no network calls. It runs the real package bundled from `src/*.js` and `weights.json` and shows the verdict, score, reasons, separate spoofing report, and the status of every check (`hit` / `pass` / `unknown` / `disabled`), plus the raw result JSON.

`demo.html` is **generated** — do not edit it by hand. After changing anything in `src/` or `weights.json`, rebuild it:

```sh
npm run build:demo        # node tools/build-demo.mjs
```

`tools/build-demo.mjs` bundles the actual sources into one inline classic script (browsers block ES module imports on `file://`) and exposes the same API as `window.VmDetectLite`. The template [`tools/demo.template.html`](tools/demo.template.html) contains only UI code — no detection logic. `test/demo.test.js` fails if `demo.html` is out of date with the sources or if the bundled scorer disagrees with `src/`.

## Usage

```js
import { detect, detectSync, score, fromLogger } from 'browser-vm-detect';

// Full check (WebGL + WebGPU + UA-CH). No network calls.
const result = await detect();
// { verdict: 'real' | 'unsure' | 'vm', score, spoofing, reasons, checks, ... }

// Optional deep mode: adds a Web Worker timing measurement.
// The measurement is recorded but only scored once weights.timing.enabled is true.
const deep = await detect({ deep: true });

// Synchronous subset (no WebGPU / high-entropy UA-CH).
const quick = detectSync();

if (result.verdict !== 'real') {
  console.log(result.reasons.map((r) => `${r.tier}: ${r.label} (${r.detail})`));
}
```

### Result

```jsonc
{
  "verdict": "unsure",            // 'real' | 'unsure' | 'vm'
  "score": 0.5,                   // unitless log-odds sum; NOT a probability or a chance of being a VM
  "spoofing": "no",               // 'yes' | 'no' | 'unknown' — separate from verdict
  "spoofingReasons": [],          // [{ id, label, detail }]
  "reasons": [                    // only signals that fired, with effective weight
    { "id": "medium.software_renderer", "tier": "medium", "label": "software renderer (SwiftShader / llvmpipe / Basic Render Driver)", "detail": "webgl2.renderer: ANGLE (Google, ... SwiftShader ...)", "weight": 4.5 }
  ],
  "checks": {                     // status of EVERY check, including ones that did not run
    "hard.vm_gpu_renderer": "pass",
    "hard.vm_gpu_vendor": "pass",
    "medium.software_renderer": "hit",
    "medium.webgl_no_hardware": "hit",
    "medium.no_webgl": "pass",
    "weak.few_cores": "pass",
    "weak.low_cores": "pass",
    "weak.no_webgpu_adapter": "pass",
    "timing.slow_readback": "disabled",
    "network.ip_list": "unknown"
  },
  "signals": { /* normalized snapshot, including signals.timing when deep mode ran */ },
  "model": { "version": "0.1.0", "bias": -4, "thresholds": { "vm": 3, "unsure": 0.5 }, "tierCaps": { /* ... */ } }
}
```

**`score` is not a probability.** There is deliberately no `probability` field: the weights are hand-set and uncalibrated, so the sigmoid of the score would look like a confidence number without meaning one. `score` is just the bias plus the capped tier weights. Use `verdict` and `reasons`.

**`checks` shows what actually ran.** Each check is `hit` (signal fired), `pass` (data was present and the check found nothing), `unknown` (no data was available, so `verdict: 'real'` means "no evidence", not "checked and clean"), or `disabled` (not scored in this configuration, e.g. timing). A `real` verdict where `hard.vm_gpu_renderer` and `medium.no_webgl` are `unknown` is different from a `real` verdict where they are `pass`.

**Probe errors are `unknown`, not evidence.** `detect()` always resolves: a browser API that throws, rejects, returns a non-promise or is patched to misbehave never rejects the call. The affected probe is recorded with an `error` and its checks stay `unknown` — an errored WebGL/WebGPU probe does not count as "no WebGL", "no hardware acceleration" or "no adapter", and never adds score. Missing data can therefore cause a miss, not a false alarm.

### Scoring a collected sample

`score()` is pure, so it also scores logger JSON files and fixtures:

```js
import { readFileSync } from 'node:fs';
import { score, fromLogger } from 'browser-vm-detect';

const sample = JSON.parse(readFileSync('samples/host.json', 'utf8'));
score(sample);            // logger shape works directly
score(fromLogger(sample));
```

## Signal tiers

The tier caps in `weights.json` make these guarantees structural, not accidental:

| Tier | Signals | Role |
|---|---|---|
| **hard** | Virtual GPU renderer/vendor names: VMware SVGA, VirtualBox, Parallels, QXL, virgl, virtio, Bochs, Hyper-V. `Basic Render` is **not** in this list. | Virtual GPU name → `vm`. **No match proves nothing** — stock VMs often expose no VM GPU name (Basic Render Driver instead), and these strings are easy to spoof. Only tier that can produce `vm`. **Only the VMware SVGA name was observed on a real VM; the other names are untested** (see below). |
| **medium** | Software renderer (SwiftShader, llvmpipe, Basic Render Driver), `webglHardwareOnly: false`, or no WebGL (webgl1 and webgl2 both fail). | → `unsure`, **never `vm`** (capped at 5.5 log-odds). A VMware guest with default flags lands here because it reports Basic Render Driver, whether 3D acceleration is off or on. |
| **weak** | ≤2/≤4 CPU cores, and "WebGPU available but no adapter". | Supporting reasons only (capped at 1.0); they can never move `real` to `unsure` or `unsure` to `vm`. Window border, screen size, RAM and `webdriver` are recorded in `signals` but **not scored** in v0.1. |
| **timing** (deep) | Worker draw + `readPixels` time divided by a CPU loop, median of rounds. | Recorded always, **scored only when `weights.timing.enabled` is true** (off by default; disabled in v0.1). |
| **network** (server) | IP membership in a VPN/datacenter CIDR list such as [X4BNet/lists_vpn](https://github.com/X4BNet/lists_vpn) (MIT). | Optional, weak, server-side only. The list includes VPNs, so a hit is not a VM verdict. Public IP is the only network input — WebRTC host candidates are masked by mDNS unless camera/mic permission was granted. |

**Consistency checks** (WebGL vendor vs renderer, WebGL vs WebGPU vendor, `navigator.platform` vs UA-CH platform, UA Chrome version vs UA-CH Chrome version) go to `spoofing`, never to the verdict. A mismatch suggests tampering; privacy-hardened browsers (Brave, Firefox RFP, Tor Browser) can trip them too.

`verdict: 'vm'` additionally requires at least one hard-tier hit, even if custom weights are used.

## Weights and tuning

All weights live in [`weights.json`](weights.json) and are exported as `DEFAULT_WEIGHTS`. Pass a partial override to try new values without editing the file:

```js
score(snapshot, {
  weights: {
    bias: -4,
    timing: { enabled: true, thresholdRatio: 4 },
    checks: { 'hard.vm_gpu_renderer': { weight: 8 }, 'weak.few_cores': { weight: 1 } }
  }
});
```

Nested objects merge per key; arrays and scalars replace. `mergeWeights(DEFAULT_WEIGHTS, override)` is exported if you want the merged object yourself. It deep-clones the result, so editing a tuned object (including `thresholds`, `tierCaps`, or check entries you did not override) never changes `DEFAULT_WEIGHTS` or later `score()` calls. Unsafe keys such as `__proto__` in an override are ignored.

## Deep timing mode (optional)

```js
const t = await detect({ deep: true, timing: { rounds: 5, cpuIterations: 200000, draws: 40, size: 384 } });
console.log(t.signals.timing); // { available, ratio, ratios, rounds, gl, error }
```

- Runs in an inline Web Worker using `OffscreenCanvas`.
- Per round: CPU loop time vs `drawArrays` × N + `readPixels` + `finish()` time, after a warm-up draw.
- Returns the median of `gpuMs / cpuMs` ratios.
- Noisy and driver-dependent; only useful as a normalized within-machine ratio.
- A Worker that is unavailable, fails to start, posts garbage or never answers resolves `{ available: false, reason, ratio: null }`; `runTimingTest()` never throws or rejects.

## Server IP helper (optional)

```js
import { readFileSync } from 'node:fs';
import { parseList, lookupIp, score } from 'browser-vm-detect';

const list = parseList(readFileSync('lists_vpn/ipv4.txt', 'utf8')); // + ipv6.txt if you want
const network = { listed: lookupIp(clientIp, list).listed, source: 'x4bnet' };
const result = score(snapshot, { network });
```

Or pass `{ ip, ipList }` and the lookup runs inside `score()`. A hit adds at most 1.0 log-odds (tier cap 1.5) and does not change a real device's verdict on its own.

The list is not bundled. Download it yourself and respect its MIT license. IPv4 and IPv6 CIDR are supported.

## Collecting samples: `tools/logger.html`

Open [`tools/logger.html`](tools/logger.html) in the browser under test, set a label, copy/download the JSON (schema `vm-logger/1`). The logger and library collect no speech-voice or media-device data. Legacy samples that still contain `voices` / `devices` are accepted; `fromLogger()` drops those fields. Then score a folder of samples:

```sh
node tools/score-samples.mjs samples/*.json [--weights tuned.json]
```

Label convention: `host`, `real`, `pc-*`, `phone-*` for real devices; `vbox-*`, `vmware-*`, `hyperv-*`, `qemu-*`, `cloud-*` for VMs. **Give each physical device its own label**: the script counts distinct labels, and labels are not devices. It prints false alarms for `vm` and `unsure` **separately**, plus VM recall per brand. It is a starter, not the final harness.

## Accuracy and evaluation

What this package claims **today**: the tier structure and the guarantees above. Nothing about accuracy.

Prior real testing: **one VMware Workstation guest and one real laptop**, 5 runs (fixtures A–E in `test/fixtures/`):

| Run | Config | Renderer seen | Verdict |
|---|---|---|---|
| A | VMware, Edge 145, 3D off | Basic Render Driver, `webglHardwareOnly: false` | `unsure` |
| B | VMware, Edge 145, 3D on, default flags | Basic Render Driver, `webglHardwareOnly: false` | `unsure` |
| C | VMware, Edge 159, 3D on, `--ignore-gpu-blocklist` | VMware SVGA 3D, `webglHardwareOnly: true` | `vm` |
| D | VMware, Edge 159, 3D on, default flags | Basic Render Driver, `webglHardwareOnly: false` | `unsure` |
| E | real laptop, Edge 159 | Intel UHD Graphics | `real` |

The earlier `vm-sample-host.json` sample (Chrome on the same laptop) is **the same computer as run E**, not a second device: same Intel UHD device ID (`0x0000468B`), 12 cores, 8 GB RAM, 1536×864 screen at DPR 1.25. Count it as one device.

That is one VM and one laptop, so it says nothing about false-positive or detection rates. **Only VMware Workstation was tested for real. The VirtualBox, Hyper-V, QEMU, Parallels, QXL, virtio and Bochs name patterns are untested against real VMs** — they follow common virtual GPU names, not measurements.

What a real accuracy claim needs:

- **300+ distinct real devices** collected instead of 1, measured once per device (keyed by a device id, not by reload or by label), with zero `vm` false alarms gives a 95% upper bound of ~1% (rule of three: 3/300).
- Report **FPR(`vm` | real)** and **FPR(`unsure` | real)** separately. Both need their own counts.
- Report VM recall **per brand** with **leave-one-VM-brand-out** validation (train on VirtualBox + VMware + Hyper-V, test on QEMU, and rotate). Include default-config VMs (3D off).
- Keep net weight/check additions out of training until a baseline is measured, otherwise the first 300 samples will just confirm your guesses.
- A test set of 300 zero-false-alarm samples is a lower bound on the error rate; more devices are needed to claim lower rates or to measure a nonzero FPR.

### Known misses

v0.1 is tuned for **maximum accuracy with no false-positive `vm` verdicts**: when the evidence is not there it returns `real` or `unsure` rather than guessing `vm`. A miss (a VM called `real` or `unsure`) is the accepted cost of that choice.

- **Missing data causes a miss, never a false alarm.** A snapshot without the fields a check needs (no WebGL data, no GPU strings, empty object) simply leaves that check `unknown` and returns `real`. That is a miss — the check never ran — not a false alarm. Always read `checks` before treating `real` as "verified clean".
- **Stock VMware Workstation returns `unsure`, not `vm`.** With 3D acceleration off *or* on and default Edge flags, the guest reports `Microsoft Basic Render Driver` and `webglHardwareOnly: false` (runs A, B, D). The medium tier only reaches `unsure` by design, so a default VMware VM is never called `vm`. `vm` was seen only in run C, where `--ignore-gpu-blocklist` exposed `VMware SVGA 3D`.
- A VM with a real GPU passed through, a spoofed-but-consistent GPU string, and plausible environment values can look like a real PC. Client-side checks cannot reliably separate that.
- GPU-passthrough cloud desktops and anti-detect browsers that patch WebGL, WebGPU and UA-CH together.
- Chrome is dropping the SwiftShader fallback for WebGL, so "software renderer" may become "no WebGL" — both are medium tier and both reach `unsure`.
- `isFallbackAdapter` is effectively never true on real devices and `adapter.info.description` is empty by default, so neither is used as a hard signal.
- Only VMware was tested. The other hard-tier name patterns are unverified against real VirtualBox/Hyper-V/QEMU/Parallels guests.

### Possible false alarms

A false alarm means a **real device** getting `unsure` or `vm`. In v0.1 only two things can do that:

- **Blocked or missing WebGL** (extension, enterprise policy, hardened/privacy browser): returns `unsure` via `medium.no_webgl` / `medium.webgl_no_hardware`, even on a real PC with a real GPU. Never `vm` — the medium tier is capped below the `vm` threshold.
- **Software rendering on real PCs** (no GPU driver installed, RDP/remote sessions, VM with a virtual display, GPU driver blocklisted by the browser): Basic Render Driver, SwiftShader or llvmpipe, and/or `webglHardwareOnly: false` → `unsure`. Never `vm`.

Unmeasured risk (would be a real `vm` false alarm, not seen on a real device): a physical PC with the Hyper-V role enabled may expose a virtual display adapter named `Microsoft Hyper-V Video`, which matches the hard-tier `/hyper-v/` pattern. That pattern is untested against real Hyper-V hosts as well as guests; check samples from Hyper-V-enabled PCs before relying on it. The other hard-tier names share this untested status.

**Not false alarms** (these never change the verdict):

- **Low core count on real devices** (2–4 cores): a weak-tier supporting reason, capped at 1.0 log-odds and never enough to leave `real`. It does not cause a false alarm.
- **Missing fields**: a check with no data stays `unknown` and the result is `real`. That is a miss (see above), not a false alarm.
- **`spoofing: 'yes'`**: consistency mismatches can fire on privacy-hardened browsers that freeze or fake GPU/UA values. `spoofing` is reported in its own field and is never added to the score or the verdict, so it is not a false alarm either. Check how you use it: a `spoofing: 'yes'` on a legitimate user is a reason to review, not a VM verdict.

## Privacy

This is **fingerprinting-grade code**: GPU strings, core count, RAM, screen size, languages, timezone and UA-CH data. v0.1 scores only GPU strings, `webglHardwareOnly`, WebGL availability, core count and WebGPU adapter presence, but the collector still reads the rest for logging. It does **not** collect speech voices or enumerate media devices. All processing is local; the package makes no network calls and stores nothing.

- If you transmit snapshots or verdicts to a server, you are collecting personal data — disclose it, get a lawful basis, and respect Global Privacy Control (`navigator.globalPrivacyControl`) on your side. The package does not send anything for you.
- Hardened browsers may freeze or randomize the values read here, which lowers recall over time and may raise `spoofing: 'yes'` on legitimate users.
- Open source doubles as an evasion checklist. Expect the GPU-name checks to be patched in anti-detect tools; the durable parts are the data, fast weight updates, and server-side signals.

## Development

```sh
npm test                  # node --test, uses the fixtures in test/fixtures/
npm run build:demo        # regenerate demo.html from src/ + weights.json
node tools/score-samples.mjs test/fixtures/vm-a-edge145-3d-off.json
```

Layout: `src/score.js` (pure scoring), `src/patterns.js` (name classifiers), `src/spoofing.js` (consistency checks), `src/gpu.js` + `src/collect.js` (browser probes), `src/timing.js` (worker test), `src/network.js` (CIDR list lookup), `src/from-logger.js`, `weights.json`, `types/index.d.ts`, `tools/build-demo.mjs` + `tools/demo.template.html` (generated `demo.html`, not shipped in the npm package).

Server-side IP lists may contain overlapping or nested CIDR ranges (common in X4BNet). `lookupIp()` handles those correctly and is order-independent.

## License

MIT
