#!/usr/bin/env node
/**
 * Score sample files collected with tools/logger.html and print an honest
 * report: false alarms for 'unsure' and 'vm' on real devices are counted
 * SEPARATELY, and VM recall is reported per label (VM brand / config).
 *
 * Usage: node tools/score-samples.mjs samples/*.json [--weights custom.json]
 *
 * Label convention (from the logger's label field):
 *   "host", "real", "phone-*", "pc-*"  -> real device
 *   "vbox-*", "vmware-*", "hyperv-*", "qemu-*"  -> VM
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { score, mergeWeights, DEFAULT_WEIGHTS, fromLogger } from '../src/index.js';

const args = process.argv.slice(2);
let weightsOverride = null;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--weights') weightsOverride = JSON.parse(readFileSync(args[++i], 'utf8'));
  else files.push(args[i]);
}
if (!files.length) {
  console.error('usage: node tools/score-samples.mjs <samples...> [--weights custom.json]');
  process.exit(2);
}

function kindOf(sample) {
  const label = String(sample.label ?? '').toLowerCase();
  if (!label) return 'unlabeled';
  if (/^(host|real|phone|pc|desktop|laptop|mobile|tablet)/.test(label)) return 'real';
  if (/^(vbox|virtualbox|vmware|hyperv|hyper-v|qemu|kvm|virtual|vm|parallels|xen|cloud)/.test(label)) return 'vm';
  return 'unknown';
}

const rows = [];
const weightOpts = weightsOverride ? { weights: mergeWeights(DEFAULT_WEIGHTS, weightsOverride) } : {};

for (const file of files) {
  const sample = JSON.parse(readFileSync(file, 'utf8'));
  const normalized = fromLogger(sample);
  const result = score(normalized, weightOpts);
  rows.push({
    file: basename(file),
    label: sample.label ?? null,
    kind: kindOf(sample),
    verdict: result.verdict,
    spoofing: result.spoofing,
    score: result.score,
    reasons: result.reasons.map((r) => r.id)
  });
}

for (const r of rows) {
  console.log(`${r.verdict.padEnd(6)} spoof=${r.spoofing.padEnd(7)} score=${String(r.score).padStart(6)}  ${r.label ?? '-'}  ${r.file}${r.reasons.length ? `  [${r.reasons.join(', ')}]` : ''}`);
}

const real = rows.filter((r) => r.kind === 'real');
const vms = rows.filter((r) => r.kind === 'vm');
const distinctReal = new Set(real.map((r) => r.label)).size;

console.log('\n--- report ---');
if (real.length) {
  const vmFalse = real.filter((r) => r.verdict === 'vm').length;
  const unsureFalse = real.filter((r) => r.verdict === 'unsure').length;
  console.log(`real samples: ${real.length} (${distinctReal} distinct labels; labels are not devices — give each device its own label)`);
  console.log(`  false alarms 'vm':     ${vmFalse}/${real.length}`);
  console.log(`  false alarms 'unsure': ${unsureFalse}/${real.length}`);
  if (real.length >= 300 && vmFalse === 0) {
    console.log('  95% upper bound for vm FPR (rule of three): <= 1.0%');
  } else if (vmFalse === 0) {
    const bound = Math.min(100, (3 / real.length) * 100);
    console.log(`  need 300 distinct real devices for a 1% claim; current upper bound ~${bound.toFixed(1)}%`);
  }
} else {
  console.log('no real-device samples found (use labels like host, real, phone-*, pc-*)');
}

if (vms.length) {
  const brands = new Map();
  for (const r of vms) {
    const brand = (r.label || 'unknown').toLowerCase().replace(/[-_ ].*$/, '');
    const entry = brands.get(brand) || { total: 0, vm: 0, unsure: 0 };
    entry.total++;
    if (r.verdict === 'vm') entry.vm++;
    else if (r.verdict === 'unsure') entry.unsure++;
    brands.set(brand, entry);
  }
  console.log(`vm samples: ${vms.length}`);
  for (const [brand, e] of brands) {
    console.log(`  ${brand.padEnd(12)} vm=${e.vm}/${e.total} unsure=${e.unsure}/${e.total}`);
  }
  console.log('  (use leave-one-brand-out when tuning weights; do not claim accuracy from the training labels alone)');
} else {
  console.log('no VM samples found (use labels like vbox-3d-off, vmware-win11, qemu-*)');
}

const spoofed = rows.filter((r) => r.spoofing === 'yes');
if (spoofed.length) {
  console.log(`\nspoofing flagged: ${spoofed.length} (reported separately from the VM verdict)`);
}
