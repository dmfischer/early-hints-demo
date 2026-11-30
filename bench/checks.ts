// Preflight checks that run before the sweep, so a setup problem fails in
// seconds with a clear message instead of producing 100 meaningless loads.
import { connect } from 'node:http2';

const TIMEOUT_MS = 10_000;

// A fixed run ID, so we can check the module adds it to every hinted URL.
// If it didn't, the browser would preload one URL and the page would request another.
const CHECK_RUN_ID = 'preflight';

interface HintedResponse {
  status: number;
  links: string[];
}

// Confirms Caddy and the origin are up and that Caddy sends a 103 with
// run-ID-tagged Link headers. Throws an Error with a message meant for the user.
export async function checkServer(base: string): Promise<string[]> {
  const url = new URL(`?fast=1&think=100&run=${CHECK_RUN_ID}`, base);
  const { status, links } = await requestWithHints(url);

  if (status === 502) {
    throw new Error('Caddy is running but the origin is not (502). Start it with: cd origin && npm run dev');
  }
  if (status !== 200) {
    throw new Error(`Expected 200 from ${url.href}, got ${status}.`);
  }
  if (links.length === 0) {
    throw new Error(
      'No 103 Early Hints arrived. Is Caddy built with the early_hints module, and does the Caddyfile have the early_hints block?',
    );
  }
  const untagged = links.filter((link) => !link.includes(`run=${CHECK_RUN_ID}`));
  if (untagged.length > 0) {
    throw new Error(`These hints are missing the run ID, so they won't match the page's asset URLs: ${untagged.join(', ')}`);
  }
  return links;
}

// Node's fetch hides 1xx responses, but the http2 client reports each one as a
// 'headers' event, which is the only way to see the 103 from a script.
function requestWithHints(url: URL): Promise<HintedResponse> {
  return new Promise((resolve, reject) => {
    // Node doesn't read the Windows certificate store, so it won't trust Caddy's
    // local CA even after `caddy trust`. This only talks to localhost.
    const session = connect(url.origin, { rejectUnauthorized: false });
    const links: string[] = [];
    let status = 0;

    const finish = (error?: Error) => {
      clearTimeout(timer);
      session.destroy();
      if (error) reject(error);
      else resolve({ status, links });
    };

    const timer = setTimeout(
      () => finish(new Error(`No response from ${url.origin} within ${TIMEOUT_MS / 1000} s.`)),
      TIMEOUT_MS,
    );

    const onError = (error: NodeJS.ErrnoException) =>
      finish(
        new Error(
          error.code === 'ECONNREFUSED'
            ? `Nothing is listening at ${url.origin}. Is Caddy running? Start it from the repository root with: ./caddy run`
            : `Could not connect to ${url.origin}: ${error.message}`,
        ),
      );
    session.on('error', onError);

    // Caddy only hints requests that look like a page navigation.
    const request = session.request({ ':path': url.pathname + url.search, 'sec-fetch-dest': 'document' });
    request.on('error', onError);
    request.on('headers', (headers) => {
      if (headers[':status'] === 103) links.push(...splitLinks(headers.link));
    });
    request.on('response', (headers) => {
      status = Number(headers[':status']);
    });
    request.on('end', () => finish());
    request.resume(); // the body isn't needed, but it must be read for 'end' to fire
    request.end();
  });
}

// Node joins repeated Link headers with ", ". Split before each "<" so commas
// inside a link's parameters can't break a link in two.
function splitLinks(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return [value]
    .flat()
    .flatMap((v) => v.split(/,\s*(?=<)/))
    .map((v) => v.trim())
    .filter(Boolean);
}
