import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const port = Number(process.env.PORT ?? 3000);

// Default server "think" time for the HTML page, overridable per request with ?think=<ms>.
const DEFAULT_THINK_MS = 1000;
const MAX_THINK_MS = 10_000;

// Optional per-load run ID (?run=<id>), appended to every asset URL so each run
// starts with assets that are not in the browser cache. Must match the
// early_hints module's cache_bust_param rules so hinted and page URLs agree.
const RUN_PARAM = 'run';
const VALID_RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

// index.html marks asset URLs with {{assetQuery}}, replaced per request.
const pageTemplate = await readFile(new URL('./index.html', import.meta.url), 'utf8');

// Each asset has a fixed synthetic delay before it is sent.
const assets = new Map(
  await Promise.all(
    [
      // Hinted assets must be fresh in the HTTP cache, or Chrome fetches them again
      // instead of reusing the Early Hints preload. Run IDs keep separate loads
      // from sharing cached copies, so the lifetime can be generous.
      { path: '/assets/style.css', file: 'style.css', type: 'text/css; charset=utf-8', delayMs: 1000, cacheControl: 'max-age=600' },
      { path: '/assets/hero.svg', file: 'hero.svg', type: 'image/svg+xml', delayMs: 500, cacheControl: 'max-age=600' },
    ].map(async (asset) => {
      const body = await readFile(new URL(`./assets/${asset.file}`, import.meta.url));
      return [asset.path, { ...asset, body }] as const;
    }),
  ),
);

function parseThink(value: string | null): number {
  if (value === null) return DEFAULT_THINK_MS;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) return DEFAULT_THINK_MS;
  return Math.min(Math.round(ms), MAX_THINK_MS);
}

// Returns "?run=<id>" for a valid run ID, or "" so asset URLs stay unchanged.
function assetQuery(value: string | null): string {
  return value !== null && VALID_RUN_ID.test(value) ? `?${RUN_PARAM}=${value}` : '';
}

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

const server = createServer(async (request, response) => {
  const started = performance.now();
  const url = new URL(request.url ?? '/', 'http://localhost');
  const dest = request.headers['sec-fetch-dest'] ?? '-';

  log(`-> ${request.method} ${url.pathname}${url.search} dest=${dest}`);
  response.on('finish', () => {
    const elapsed = Math.round(performance.now() - started);
    log(`<- ${response.statusCode} ${url.pathname} ${elapsed}ms`);
  });

  if (request.method !== 'GET') {
    response.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
    response.end('Method Not Allowed');
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    const think = parseThink(url.searchParams.get('think'));
    const page = pageTemplate.replaceAll('{{assetQuery}}', assetQuery(url.searchParams.get(RUN_PARAM)));
    await sleep(think);
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Server-Timing': `think;dur=${think}`,
    });
    response.end(page);
    return;
  }

  const asset = assets.get(url.pathname);
  if (asset) {
    await sleep(asset.delayMs);
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Cache-Control': asset.cacheControl,
      'Server-Timing': `delay;dur=${asset.delayMs}`,
    });
    response.end(asset.body);
    return;
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Not Found');
});

server.listen(port, '127.0.0.1', () => {
  log(`Origin listening on http://127.0.0.1:${port}`);
});
