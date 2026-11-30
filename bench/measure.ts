// One page load in a fresh browser context, and the timings read from it.
import type { Browser } from 'playwright';

export type Mode = 'off' | 'on';

// File names of the assets the Caddyfile hints. Keep in sync with its early_hints links.
export const HINTED_ASSETS = ['style.css', 'hero.svg'];

// How long to wait after `load` before reading LCP. A late paint (for example
// the hero image decoding) can still produce a newer LCP entry just after load.
const LCP_SETTLE_MS = 500;

export interface Load {
  mode: Mode;
  think: number;
  order: number;
  runId: string;
}

export interface AssetTiming {
  name: string;
  initiatorType: string;
  startTime: number;
  responseEnd: number;
  transferSize: number;
}

// What the page reports about itself. Every timing is in ms from navigation start.
export interface PageMetrics {
  protocol: string | null;
  firstInterimResponseStart: number | null;
  finalResponseHeadersStart: number | null;
  responseEnd: number | null;
  serverThink: number | null;
  fcp: number | null;
  lcp: number | null;
  lcpUrl: string | null;
  assets: AssetTiming[];
}

export interface LoadRecord extends Load, PageMetrics {
  hintDelivered: boolean | null;
  hintsUsed: number | null;
  error: string | null;
}

const NO_METRICS: PageMetrics = {
  protocol: null,
  firstInterimResponseStart: null,
  finalResponseHeadersStart: null,
  responseEnd: null,
  serverThink: null,
  fcp: null,
  lcp: null,
  lcpUrl: null,
  assets: [],
};

// Never throws: a failed load becomes a record with an error, so one bad load
// doesn't throw away the rest of the sweep.
export async function measureLoad(browser: Browser, base: string, load: Load): Promise<LoadRecord> {
  const url = new URL(base);
  url.searchParams.set('fast', load.mode === 'on' ? '1' : '0');
  url.searchParams.set('think', String(load.think));
  // Our own run ID, rather than one Caddy generates, so a record can be found in the origin log.
  url.searchParams.set('run', load.runId);

  // A new context has an empty HTTP cache, so earlier loads can't help or hurt this one.
  // ignoreHTTPSErrors covers Caddy's local certificate if it isn't trusted.
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForTimeout(LCP_SETTLE_MS);
    return toRecord(load, await page.evaluate(collectMetrics), null);
  } catch (error) {
    return toRecord(load, NO_METRICS, (error as Error).message.split('\n')[0]);
  } finally {
    await context.close();
  }
}

// Runs inside the page. Playwright sends it as source text, so it must not use
// anything from this module, and it avoids named inner helpers because tsx
// would wrap them in a helper that doesn't exist in the page.
async function collectMetrics(): Promise<PageMetrics> {
  // These two fields are newer than TypeScript's DOM types.
  const nav = performance.getEntriesByType('navigation')[0] as
    | (PerformanceNavigationTiming & { firstInterimResponseStart?: number; finalResponseHeadersStart?: number })
    | undefined;

  const fcp = performance.getEntriesByName('first-contentful-paint')[0];

  // LCP entries aren't in the performance timeline, only available to an observer.
  // buffered: true replays the ones that already happened; the last is the final LCP.
  const lcp = await new Promise<(PerformanceEntry & { url?: string }) | undefined>((resolve) => {
    new PerformanceObserver((list) => resolve(list.getEntries().at(-1))).observe({
      type: 'largest-contentful-paint',
      buffered: true,
    });
    // If nothing qualified as LCP, the observer never fires.
    setTimeout(() => resolve(undefined), 1000);
  });

  const assets = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((entry) => new URL(entry.name).pathname.startsWith('/assets/'))
    .map((entry) => ({
      name: new URL(entry.name).pathname.split('/').pop() ?? entry.name,
      initiatorType: entry.initiatorType,
      startTime: entry.startTime,
      responseEnd: entry.responseEnd,
      transferSize: entry.transferSize,
    }));

  return {
    protocol: nav?.nextHopProtocol ?? null,
    firstInterimResponseStart: nav?.firstInterimResponseStart ?? null,
    // Not responseStart: with a 103, responseStart is when the 103 arrived.
    finalResponseHeadersStart: nav?.finalResponseHeadersStart ?? null,
    responseEnd: nav?.responseEnd ?? null,
    serverThink: nav?.serverTiming.find((timing) => timing.name === 'think')?.duration ?? null,
    fcp: fcp?.startTime ?? null,
    lcp: lcp?.startTime ?? null,
    lcpUrl: lcp?.url || null,
    assets,
  };
}

function toRecord(load: Load, metrics: PageMetrics, error: string | null): LoadRecord {
  const round = (ms: number | null) => (ms === null ? null : Math.round(ms * 10) / 10);
  const succeeded = error === null;
  return {
    ...load,
    ...metrics,
    firstInterimResponseStart: round(metrics.firstInterimResponseStart),
    finalResponseHeadersStart: round(metrics.finalResponseHeadersStart),
    responseEnd: round(metrics.responseEnd),
    fcp: round(metrics.fcp),
    lcp: round(metrics.lcp),
    assets: metrics.assets.map((asset) => ({
      ...asset,
      startTime: round(asset.startTime)!,
      responseEnd: round(asset.responseEnd)!,
    })),
    // Chrome reports 0 when no 103 arrived.
    hintDelivered: succeeded && metrics.firstInterimResponseStart !== null ? metrics.firstInterimResponseStart > 0 : null,
    // 'early-hints' means Chrome served the asset from the hint's preload, not just that a 103 arrived.
    hintsUsed: succeeded
      ? HINTED_ASSETS.filter((name) =>
          metrics.assets.some((asset) => asset.name === name && asset.initiatorType === 'early-hints'),
        ).length
      : null,
    error,
  };
}
