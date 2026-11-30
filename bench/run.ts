// Entry point: checks the setup, runs the shuffled sweep, then writes the JSON,
// the HTML report and a terminal summary.
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { checkServer } from './checks.js';
import { HINTED_ASSETS, measureLoad, type Load, type LoadRecord, type Mode } from './measure.js';
import { writeReport, type Meta } from './report.js';
import { formatRows, headline, sanityChecks, summarize } from './stats.js';

// The origin caps think at 10000 ms, so a larger value would be mislabelled.
const MAX_THINK_MS = 10_000;

interface Options {
  runs: number;
  thinks: number[];
  base: string;
  headed: boolean;
  seed: number;
}

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      runs: { type: 'string', default: '10' },
      think: { type: 'string', default: '0,250,500,1000,2000' },
      url: { type: 'string', default: 'https://localhost:8443/' },
      headed: { type: 'boolean', default: false },
      seed: { type: 'string' },
    },
  });

  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number of 1 or more.');

  const thinks = [...new Set(values.think.split(',').map((part) => Number(part.trim())))].sort((a, b) => a - b);
  if (thinks.some((ms) => !Number.isInteger(ms) || ms < 0 || ms > MAX_THINK_MS)) {
    throw new Error(`--think must be a comma-separated list of whole numbers from 0 to ${MAX_THINK_MS}.`);
  }

  const base = new URL(values.url).href; // throws on an invalid URL

  const seed = values.seed === undefined ? Math.floor(Math.random() * 2 ** 32) : Number(values.seed);
  if (!Number.isInteger(seed)) throw new Error('--seed must be a whole number.');

  return { runs, thinks, base, headed: values.headed, seed };
}

// A small seeded random generator (mulberry32), so a run's order can be repeated with --seed.
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// Shuffled so slow drift on the machine (heat, background work) spreads over
// both modes instead of favouring whichever runs first.
function shuffle<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// Safe in file names on Windows (no colons) and valid as a run ID ([A-Za-z0-9_-]).
function timestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace(/:/g, '-');
}

function progressLine(record: LoadRecord, total: number): string {
  const prefix = `[${record.order}/${total}] ${record.mode.padEnd(3)} think=${record.think}`;
  if (record.error) return `${prefix} error: ${record.error}`;
  const lcp = record.lcp === null ? '-' : `${Math.round(record.lcp)}ms`;
  return `${prefix} lcp=${lcp} hints-used=${record.hintsUsed}/${HINTED_ASSETS.length}`;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

let options: Options;
try {
  options = parseOptions();
} catch (error) {
  fail(`Invalid options: ${(error as Error).message}`);
}

try {
  const links = await checkServer(options.base);
  console.log(`Preflight ok: Caddy sent a 103 with ${links.length} hints.`);
} catch (error) {
  fail(
    `Preflight failed: ${(error as Error).message}\n` +
      'Is the origin running (cd origin && npm run dev) and is Caddy running (./caddy run)?',
  );
}

const started = new Date();
const stamp = timestamp(started);
const modes: Mode[] = ['off', 'on'];
const loads: Load[] = shuffle(
  options.thinks.flatMap((think) =>
    modes.flatMap((mode) => Array.from({ length: options.runs }, () => ({ mode, think }))),
  ),
  seededRandom(options.seed),
).map((load, index) => ({ ...load, order: index + 1, runId: `b${stamp}-${index + 1}` }));

const browser = await chromium.launch({ headless: !options.headed });
const chromiumVersion = browser.version();
const records: LoadRecord[] = [];
try {
  // Discarded: the first load pays for browser and connection startup.
  await measureLoad(browser, options.base, { mode: 'on', think: 500, order: 0, runId: `b${stamp}-warmup` });

  for (const load of loads) {
    const record = await measureLoad(browser, options.base, load);
    records.push(record);
    console.log(progressLine(record, loads.length));
  }
} finally {
  await browser.close();
}

const rows = summarize(records, options.thinks);
const checks = sanityChecks(records);
const meta: Meta = {
  date: started.toISOString(),
  options,
  chromium: chromiumVersion,
  os: `${os.type()} ${os.release()} (${os.arch()})`,
  node: process.version,
};

const resultsDir = new URL('./results/', import.meta.url);
await mkdir(resultsDir, { recursive: true });
const jsonPath = fileURLToPath(new URL(`${stamp}.json`, resultsDir));
const htmlPath = fileURLToPath(new URL(`${stamp}.html`, resultsDir));
await writeFile(jsonPath, JSON.stringify({ meta, records }, null, 2));
await writeReport(htmlPath, { meta, headline: headline(rows), rows, checks, records });

console.log(`\n${headline(rows)}`);
console.table(formatRows(rows));
for (const check of checks) console.log(`${check.ok ? 'pass' : 'WARN'}  ${check.label}: ${check.detail}`);
console.log(`\nResults: ${jsonPath}\nReport:  ${htmlPath}`);
