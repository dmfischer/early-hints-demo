# early-hints-demo

A local lab for seeing what `103 Early Hints` does to page load time.

Caddy sits in front of a deliberately slow Node origin. A custom Caddy module can send a 103 with `Link: rel=preload` headers while the origin is still "thinking", so the browser can fetch the page's CSS and hero image before the HTML arrives. A query parameter switches hints on and off, so the same page can be compared both ways.

```
Browser ──h2/TLS──▶ Caddy https://localhost:8443 ──▶ origin http://127.0.0.1:3000
                     └─ early_hints module: run ID on every load,
                        103 + Link headers when ?fast=1
```

## Current state

| Part | State |
|---|---|
| HTTPS proxy over HTTP/2 on `https://localhost:8443` | Done |
| Origin with synthetic delays (HTML, CSS, image) and request logging | Done |
| `early_hints` Caddy module with an on/off toggle (`?fast=1`) | Done |
| Automatic per-load cache busting with generated run IDs | Done |
| Playwright benchmark: hints off vs on across think times, with an HTML report | Done |
| Page banner with toggle link and on-page timing readout | Not started |

## Repository layout

| Path | What it is |
|---|---|
| `Caddyfile` | Caddy config: HTTPS site, `early_hints` block, reverse proxy to the origin |
| `caddy/earlyhints/` | The `early_hints` Caddy module (Go), its tests and [README](caddy/earlyhints/README.md) |
| `origin/` | Node + TypeScript origin server, page and assets |
| `bench/` | Playwright benchmark that compares hints off and on (see [Benchmark](#benchmark)) |
| `docs/mvp-plan.md` | [MVP plan](docs/mvp-plan.md): design, delays, verification steps |

## Prerequisites

- Node.js
- Go
- xcaddy: `go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest`

## Setup

From the repository root:

```
# build Caddy with the early_hints module (output: ./caddy, or caddy.exe on Windows)
xcaddy build v2.11.9 --with github.com/dmfischer/early-hints-demo/caddy/earlyhints=./caddy/earlyhints

# trust Caddy's local certificate once (needs administrator or sudo rights)
./caddy trust

# install origin dependencies
cd origin && npm install
```

Rebuild Caddy after changing the Go code, then restart it. `./caddy reload` only picks up `Caddyfile` changes and keeps running the old code. The module's tests run with `go test ./...` from `caddy/earlyhints`.

## Running

```
# terminal 1
cd origin
npm run dev        # origin on http://127.0.0.1:3000

# terminal 2, from the repository root
./caddy run        # https://localhost:8443
```

## Query parameters

| Parameter | Effect |
|---|---|
| `fast=1` | Send a 103 Early Hints response (off by default). The name is set by `toggle_param` in the `Caddyfile`. |
| `think=<ms>` | Origin delay before sending the HTML (default 1000, max 10000) |
| `run=<id>` | Optional. Without it, Caddy generates a new run ID for every load. Pass one to reuse it, for example to see a warm-cache load. Allowed characters: letters, digits, `-`, `_` (up to 64); an invalid value is replaced with a generated one. |

### How cache busting works
I noticed that on refresh a request with no early hints had the same load time as a request with early hints as the assets were fetched from the memory cache. Cache busting let's me force the request to only use early hints to fetch the assets.

Every page load gets a run ID, with hints on or off. The `early_hints` module (`cache_bust_param run`) keeps a valid `?run=` from the URL, or generates a random one and adds it to the URL before the request reaches the origin. The module adds `?run=<id>` to every hinted URL, and the origin adds the same `?run=<id>` to the asset URLs in the HTML. Every load therefore uses asset URLs the browser hasn't seen, so nothing comes from the cache, while the preload still matches what the page asks for.

To compare, just load each URL. Reloading is fine, because each load gets a new ID:

- `https://localhost:8443/?fast=0`
- `https://localhost:8443/?fast=1`

To see a warm-cache load, pass the same `run` twice, for example `?fast=1&run=warm1`.

With the default delays (think 1000 ms, CSS 1000 ms, image 500 ms), expect first paint at about 2000 ms with hints off and about 1000 ms with hints on.

## Checking that hints work

- **curl:** `curl -sk --http2 -o /dev/null -D - -H "Sec-Fetch-Dest: document" "https://localhost:8443/?fast=1"` shows `HTTP/2 103` with `link:` headers that include `?run=<id>`, then `HTTP/2 200`.
- **Origin log:** the page URL has a single `run=<id>`. With hints on, each asset is requested once with that same ID, a few milliseconds after the page request and before the HTML finishes.
- **Chrome DevTools:** the Network panel's Initiator column shows `early-hints` for the hinted assets.

See [docs/mvp-plan.md](docs/mvp-plan.md) for full verification steps.

## Benchmark

`bench/` loads the page in headless Chromium with hints off and on at several server think times, then reports how much Early Hints improve LCP and FCP. The gain grows with think time until it reaches the CSS fetch time (1000 ms), then levels off, because hints can only save as much time as the hinted files take to download.

![Benchmark report: median LCP with hints off and on, and the LCP gain levelling off at the 1000 ms CSS fetch time](docs/images/bench-report.png)

### Prerequisites

The origin and Caddy must be running (see [Running](#running)). Then install the benchmark's dependencies once:

```
cd bench
npm install
npx playwright install chromium
```

### Running it

```
cd bench
npm run bench                                  # 10 loads per cell, about 5 minutes
npm run bench -- --runs 3 --think 0,500,1000   # a quicker run
```

| Option | Default | Meaning |
|---|---|---|
| `--runs <n>` | `10` | Loads per (mode, think time) cell |
| `--think <list>` | `0,250,500,1000,2000` | Comma-separated think times in ms (0 to 10000) |
| `--url <base>` | `https://localhost:8443/` | Proxy base URL |
| `--headed` | off | Show the Chromium window |
| `--seed <n>` | random | Shuffle seed; reuse one from a report to repeat its load order |

Before the sweep, the benchmark sends one request to check that Caddy and the origin are up and that a 103 arrives with run IDs in its links. If not, it stops with a message saying what's wrong.

### How it measures

- **A fresh browser context per load**, so every load starts with an empty cache.
- **Shuffled load order**, so slow changes on the machine don't favour one mode.
- **Its own run ID per load** (`run=b<timestamp>-<n>`), so any record can be found in the origin log.
- **Medians**, so a few slow loads can't skew the result. The gain is median LCP off minus median LCP on.
- **`initiatorType === 'early-hints'`** on the asset timings, which shows Chrome actually used the preload rather than only receiving the 103.

### Output

Each run writes two files to `bench/results/` (ignored by git), named by start time:

- `<timestamp>.json`: one record per load, plus the run options, Chromium version and OS.
- `<timestamp>.html`: the report. It opens with a double-click; the results are built into the page, and only Chart.js is loaded from a CDN. It shows the headline result, charts of LCP, LCP gain and FCP against think time, the summary table and sanity checks (all loads h2, 103s only on "on" loads, hints used, no asset downloaded twice).

The terminal shows a progress line per load, then the summary table and the sanity checks.

### Things to know when reading the results

- **The delays are simulated on localhost** (CSS 1000 ms, image 500 ms), so the numbers show the mechanism, not real-world gains. It's one browser, headless by default.
- **The LCP element is the page text, not the hero image.** Chrome leaves very simple images out of LCP, and `hero.svg` is tiny for its size on screen. The CSS blocks the first paint either way, so the gain is the same.
- **A hinted asset's `startTime` is when the page asked for it**, not when the hint's download started, and its `transferSize` is 0 because it comes from the preload. `firstInterimResponseStart` shows when the 103 arrived.

## Things that break Early Hints

- **Uncacheable hinted assets.** Chrome stores preloads in its HTTP cache. With `no-store`, no cache headers, or only an `ETag`, Chrome downloads the asset a second time. The hinted assets use `max-age=600`, and run IDs keep separate loads apart.
- **Plain HTTP/1.1.** Chrome ignores a 103 over HTTP/1.1, which is why Caddy serves HTTPS with HTTP/2.
- **More than one 103.** Chrome uses only the first one, so the origin must not send its own.
- **Caddy's `encode` directive.** It is known to swallow 103 responses.
- **Windows' built-in `curl.exe`.** It has no HTTP/2 support. Use Git Bash's `curl` instead.
