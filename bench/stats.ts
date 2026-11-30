// Summaries of the raw load records: medians per cell, the headline and the sanity checks.
import { HINTED_ASSETS, type LoadRecord, type Mode } from './measure.js';

// The origin delays style.css by this much (see origin/server.ts). The gain
// from hints should level off here, because that's all the time there is to save.
export const CSS_DELAY_MS = 1000;

// Share of "on" loads that must use every hint before the check passes.
const MIN_HINT_USE_RATE = 0.9;

export interface Spread {
  p25: number;
  median: number;
  p75: number;
}

export interface CellStats {
  loads: number;
  lcp: Spread | null;
  fcp: Spread | null;
}

export interface SummaryRow {
  think: number;
  off: CellStats;
  on: CellStats;
  // Difference of the two medians. The loads aren't paired, so there are no per-load differences to take a median of.
  gainMs: number | null;
  gainPct: number | null;
  expectedGainMs: number;
  hintsDelivered: number;
  hintsUsed: number;
  hintsPossible: number;
}

export interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

// Linear interpolation between the closest ranks, the same as a spreadsheet's PERCENTILE.
export function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  return { p25: quantile(values, 0.25)!, median: quantile(values, 0.5)!, p75: quantile(values, 0.75)! };
}

const succeeded = (records: LoadRecord[]) => records.filter((record) => record.error === null);
const numbers = (values: (number | null)[]) => values.filter((value): value is number => value !== null);

function cellStats(records: LoadRecord[]): CellStats {
  return {
    loads: records.length,
    lcp: spread(numbers(records.map((record) => record.lcp))),
    fcp: spread(numbers(records.map((record) => record.fcp))),
  };
}

export function summarize(records: LoadRecord[], thinks: number[]): SummaryRow[] {
  const ok = succeeded(records);
  return thinks.map((think) => {
    const cell = (mode: Mode) => ok.filter((record) => record.mode === mode && record.think === think);
    const off = cellStats(cell('off'));
    const on = cellStats(cell('on'));
    const gainMs = off.lcp && on.lcp ? off.lcp.median - on.lcp.median : null;
    return {
      think,
      off,
      on,
      gainMs,
      gainPct: gainMs !== null && off.lcp ? (gainMs / off.lcp.median) * 100 : null,
      expectedGainMs: Math.min(think, CSS_DELAY_MS),
      hintsDelivered: cell('on').filter((record) => record.hintDelivered).length,
      hintsUsed: cell('on').reduce((sum, record) => sum + (record.hintsUsed ?? 0), 0),
      hintsPossible: on.loads * HINTED_ASSETS.length,
    };
  });
}

// The same rows for console.table and the HTML report, so both always agree.
export function formatRows(rows: SummaryRow[]): Record<string, string>[] {
  const ms = (value: number | null | undefined) => (value == null ? '-' : String(Math.round(value)));
  return rows.map((row) => ({
    'think (ms)': String(row.think),
    'LCP off (median)': ms(row.off.lcp?.median),
    'LCP on (median)': ms(row.on.lcp?.median),
    'gain (ms)': ms(row.gainMs),
    'expected gain (ms)': `~${row.expectedGainMs}`,
    'gain (%)': row.gainPct === null ? '-' : `${Math.round(row.gainPct)}%`,
    '103 delivered (on)': `${row.hintsDelivered}/${row.on.loads}`,
    'hints used (on)': `${row.hintsUsed}/${row.hintsPossible}`,
  }));
}

// Prefers the think time equal to the CSS delay, where the full gain should first appear.
export function headline(rows: SummaryRow[]): string {
  const withGain = rows.filter((row) => row.gainMs !== null);
  if (withGain.length === 0) return 'No think time has LCP results for both modes.';
  const row =
    withGain.find((candidate) => candidate.think === CSS_DELAY_MS) ??
    withGain.reduce((best, candidate) => (candidate.gainMs! > best.gainMs! ? candidate : best));
  const off = Math.round(row.off.lcp!.median);
  const on = Math.round(row.on.lcp!.median);
  const verb = row.gainMs! > 0 ? 'cut' : 'changed';
  return `At ${row.think} ms of server think time, Early Hints ${verb} median LCP from ${off} ms to ${on} ms (${Math.round(row.gainPct!)}%).`;
}

export function sanityChecks(records: LoadRecord[]): Check[] {
  const ok = succeeded(records);
  const on = ok.filter((record) => record.mode === 'on');
  const off = ok.filter((record) => record.mode === 'off');
  const failed = records.length - ok.length;

  const notH2 = ok.filter((record) => record.protocol !== 'h2');
  const onWithout103 = on.filter((record) => !record.hintDelivered);
  const offWith103 = off.filter((record) => record.hintDelivered);
  const allHintsUsed = on.filter((record) => record.hintsUsed === HINTED_ASSETS.length);
  const useRate = on.length === 0 ? 0 : allHintsUsed.length / on.length;
  // Two fetches of one asset means the preload wasn't reused, usually a caching problem.
  const fetchedTwice = ok.filter((record) => {
    const names = record.assets.map((asset) => asset.name);
    return new Set(names).size !== names.length;
  });

  // The rate per think time shows whether misses cluster, for example at think 0.
  const rateByThink = [...new Set(on.map((record) => record.think))]
    .sort((a, b) => a - b)
    .map((think) => {
      const cell = on.filter((record) => record.think === think);
      const used = cell.filter((record) => record.hintsUsed === HINTED_ASSETS.length).length;
      return `think ${think}: ${used}/${cell.length}`;
    })
    .join(', ');

  return [
    {
      label: 'Every load finished',
      ok: failed === 0,
      detail: failed === 0 ? `${records.length} loads` : `${failed} of ${records.length} loads failed; see "error" in the JSON`,
    },
    {
      label: 'Every load used HTTP/2',
      ok: notH2.length === 0,
      detail:
        notH2.length === 0
          ? 'all h2'
          : `${notH2.length} loads used ${[...new Set(notH2.map((record) => record.protocol))].join(', ')}`,
    },
    {
      label: 'Every "on" load got a 103, and no "off" load did',
      ok: onWithout103.length === 0 && offWith103.length === 0,
      detail: `on without 103: ${onWithout103.length}/${on.length}, off with 103: ${offWith103.length}/${off.length}`,
    },
    {
      label: `Chrome used every hint on at least ${MIN_HINT_USE_RATE * 100}% of "on" loads`,
      ok: useRate >= MIN_HINT_USE_RATE,
      detail: `${Math.round(useRate * 100)}% (${rateByThink})`,
    },
    {
      label: 'No asset was downloaded twice in one load',
      ok: fetchedTwice.length === 0,
      detail: fetchedTwice.length === 0 ? 'none' : `${fetchedTwice.length} loads fetched an asset twice`,
    },
  ];
}
