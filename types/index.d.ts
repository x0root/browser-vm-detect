export type Verdict = 'real' | 'unsure' | 'vm';
export type SpoofingVerdict = 'yes' | 'no' | 'unknown';
export type Tier = 'hard' | 'medium' | 'weak' | 'timing' | 'network';
/** 'hit' = signal fired; 'pass' = data present, no signal; 'unknown' = no data (missing or probe error); 'disabled' = not scored. */
export type CheckStatus = 'hit' | 'pass' | 'unknown' | 'disabled';

export interface GlProbe {
  available: boolean;
  version?: string | null;
  renderer?: string | null;
  vendor?: string | null;
  unmaskedRenderer?: string | null;
  unmaskedVendor?: string | null;
  rendererSource?: 'masked' | 'unmasked';
  maxTextureSize?: number | null;
  extensions?: string[] | null;
  /** Set when the probe itself failed; the scorer then reports checks as 'unknown'. */
  error?: string | null;
  eventError?: string | null;
}

export interface WebGpuProbe {
  available: boolean;
  /** false when requestAdapter() returned null; null when the probe errored. */
  hasAdapter?: boolean | null;
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  fallback?: boolean;
  adapter?: unknown;
  /** Set when the probe itself failed; the WebGPU check then stays 'unknown'. */
  error?: string | null;
}

export interface UAData {
  brands?: Array<{ brand: string; version: string }>;
  fullVersionList?: Array<{ brand: string; version: string }>;
  mobile?: boolean;
  platform?: string;
  architecture?: string;
  bitness?: string;
  model?: string;
  platformVersion?: string;
  uaFullVersion?: string;
  formFactors?: string[];
  error?: string;
}

export interface TimingResult {
  available: boolean;
  ratio: number | null;
  ratios?: number[];
  rounds?: number;
  gl?: string | null;
  error?: string | null;
  reason?: string;
}

/** Raw browser snapshot, logger JSON ("vm-logger/1"), or a fixture. */
export interface Snapshot {
  schema?: string;
  label?: string | null;
  collectedAt?: string;
  secureContext?: boolean | null;
  userAgent?: string;
  platform?: string;
  languages?: string[];
  timezone?: string | null;
  hardwareConcurrency?: number | null;
  deviceMemory?: number | null;
  webdriver?: boolean;
  maxTouchPoints?: number | null;
  screen?: {
    width?: number | null;
    height?: number | null;
    availWidth?: number | null;
    availHeight?: number | null;
    colorDepth?: number | null;
  };
  window?: {
    outerWidth?: number | null;
    outerHeight?: number | null;
    innerWidth?: number | null;
    innerHeight?: number | null;
    devicePixelRatio?: number | null;
  };
  physicalWidth?: number | null;
  physicalHeight?: number | null;
  /** true when a WebGL context created with failIfMajorPerformanceCaveat succeeded. */
  webglHardwareOnly?: boolean | null;
  webgl1?: GlProbe | null;
  webgl2?: GlProbe | null;
  webgpu?: WebGpuProbe | null;
  uaData?: UAData | null;
  timing?: TimingResult | null;
  [key: string]: unknown;
}

export interface NormalizedSnapshot extends Omit<Snapshot, 'screen' | 'window'> {
  label: string | null;
  screen: { width: number | null; height: number | null; availWidth: number | null; availHeight: number | null; colorDepth: number | null };
  window: { outerWidth: number | null; outerHeight: number | null; innerWidth: number | null; innerHeight: number | null; devicePixelRatio: number };
  physicalWidth: number | null;
  physicalHeight: number | null;
  webglHardwareOnly: boolean | null;
  webgl1: GlProbe | null;
  webgl2: GlProbe | null;
  webgpu: WebGpuProbe | null;
  uaData: UAData | null;
  timing: TimingResult | null;
}

export interface Reason {
  id: string;
  tier: Tier;
  label: string;
  detail: string;
  weight: number;
}

export interface SpoofingReason {
  id: string;
  label: string;
  detail: string;
}

export interface ScoreResult {
  verdict: Verdict;
  /** Unitless log-odds sum of weights. NOT a probability or a chance of being a VM. */
  score: number;
  spoofing: SpoofingVerdict;
  spoofingReasons: SpoofingReason[];
  reasons: Reason[];
  /** Status of every check, including checks that did not run ('unknown'). */
  checks: Record<string, CheckStatus>;
  signals: NormalizedSnapshot;
  model: {
    version: string;
    bias: number;
    thresholds: { vm: number; unsure: number };
    tierCaps: Record<string, number>;
  };
}

export interface CheckWeight {
  tier: Tier;
  weight: number;
  label: string;
}

export interface Weights {
  version: string;
  notes?: string;
  bias: number;
  thresholds: { vm: number; unsure: number };
  tierCaps: Partial<Record<Tier, number>> & Record<string, number>;
  checks: Record<string, CheckWeight>;
  timing?: { enabled: boolean; thresholdRatio: number; note?: string };
  network?: { enabled: boolean; maxPerCheck: number };
  [key: string]: unknown;
}

export interface DetectOptions {
  /** Browser globals; defaults to globalThis. */
  env?: Record<string, unknown>;
  /** Pre-built snapshot; skips collection. */
  snapshot?: Snapshot;
  /** Run the worker timing test. */
  deep?: boolean;
  timing?: { rounds?: number; cpuIterations?: number; draws?: number; size?: number; timeoutMs?: number };
  /** Partial override merged over weights.json. */
  weights?: Partial<Weights> & Record<string, unknown>;
  /** Server-side IP list result. */
  network?: { listed: boolean; source?: string; matchedCidr?: string | null };
  ip?: string;
  ipList?: ParsedList;
}

export interface CidrEntry {
  family: 'v4' | 'v6';
  cidr: string;
  start: bigint;
  end: bigint;
}

export interface ParsedList {
  v4: CidrEntry[];
  v6: CidrEntry[];
  count: number;
  invalid: number;
}

export const DEFAULT_WEIGHTS: Weights;
export const VERSION: string;

export function detect(options?: DetectOptions): Promise<ScoreResult>;
export function detectSync(options?: Omit<DetectOptions, 'deep' | 'timing'>): ScoreResult;
export function score(snapshot: Snapshot, options?: DetectOptions): ScoreResult;
export function normalizeSnapshot(raw?: Snapshot): NormalizedSnapshot;
export function mergeWeights(base: Weights, override?: Record<string, unknown>): Weights;
export function collectFromBrowser(env?: Record<string, unknown>): Promise<Snapshot>;
export function collectFromBrowserSync(env?: Record<string, unknown>): Snapshot;
export function fromLogger(loggerJson: Snapshot): NormalizedSnapshot;
export function checkSpoofing(snapshot: Snapshot): { spoofing: SpoofingVerdict; spoofingReasons: SpoofingReason[] };
export function runTimingTest(options?: DetectOptions['timing']): Promise<TimingResult>;
export function median(values: Array<number | null | undefined>): number | null;
export function workerSource(): string;
export function parseList(text: string): ParsedList;
export function parseCidr(text: string): CidrEntry | null;
export function lookupIp(ip: string, list: ParsedList): { listed: boolean; cidr: string | null; valid: boolean };

declare const _default: {
  detect: typeof detect;
  detectSync: typeof detectSync;
  score: typeof score;
  VERSION: string;
};
export default _default;
