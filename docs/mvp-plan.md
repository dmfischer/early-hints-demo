# Early Hints MVP

A minimal lab for comparing page loads with and without a `103 Early Hints` response. Caddy is the proxy, and a small custom Caddy module sends the hint. The origin is a Node server with synthetic delays. A query parameter switches hints on and off.

## Status

| Part | State |
|---|---|
| HTTPS proxy on `https://localhost:8443` (HTTP/2) | Done |
| Origin with synthetic delays and request logging | Done |
| `early_hints` Caddy module with an on/off toggle | Done |
| Automatic per-load cache busting with generated run IDs | Done |
| Page banner with toggle link and on-page timing readout | Not started |

## Goal

Load the same page in two modes through Caddy and see the difference:

- **Hints on (`?fast=1`):** Caddy sends a `103 Early Hints` with fixed `Link` headers right away, then forwards the origin's slow `200`.
- **Hints off (`?fast=0` or no parameter):** Caddy forwards the `200` only.

The toggle's name is set with `toggle_param fast` in the `Caddyfile`. The module's default is `eh`.

The origin has no knowledge of Early Hints.

## Architecture

```
Browser ──h2/TLS──▶ Caddy https://localhost:8443 ──http/1.1──▶ origin http://127.0.0.1:3000
                     │
                     └─ early_hints module: give the request a run ID; on a GET page
                        navigation with ?fast=1, send 103 with the configured Link
                        headers (carrying the run ID), then proxy
```

Constraints:

- **HTTPS and HTTP/2 are required.** Chrome ignores a 103 sent over plain HTTP/1.1. Caddy serves `https://localhost:8443` with its local certificate authority. Run `caddy trust` once (with administrator or sudo rights) so the browser trusts the certificate.
- **Protocols are pinned to `h1 h2`.** This keeps the protocol the same across runs, with no switching to HTTP/3.
- **Do not use the `encode` directive.** It is known to swallow 103 responses.
- **Only one component sends a 103.** Chrome uses only the first 103 it receives, so the origin must not send its own.

## Early Hints module

The module lives in `caddy/earlyhints/` and is compiled into a custom Caddy binary with xcaddy. See `caddy/earlyhints/README.md` for full details.

It sends a 103 only when all of these are true:

- the method is `GET`
- `Sec-Fetch-Dest` is `document` (a page navigation)
- the toggle query parameter is `1` (`?fast=1` with this repository's `Caddyfile`)

After the 103 it removes the `Link` headers again, so the final `200` is exactly what the origin sent.

The hints are configured in the `Caddyfile`, one quoted `link` line per hint, with no commas between lines:

```caddyfile
early_hints {
	cache_bust_param run
	toggle_param fast
	link "</assets/style.css>; rel=preload; as=style"
	link "</assets/hero.svg>; rel=preload; as=image"
}
```

### Cache busting with run IDs

A load that finds the assets already in the browser cache doesn't show what Early Hints does. To make every load start cold without clearing the cache, every page load gets a run ID automatically:

- The module (`cache_bust_param run`) keeps a valid `?run=` from the page URL. If there isn't one, or it's invalid, the module generates a random ID and sets it on the URL before the request reaches the origin. This happens with hints on or off, so both modes start cold.
- The module appends `?run=<id>` to every hinted URL.
- The origin reads `run` from the URL and appends the same `?run=<id>` to the asset URLs in the HTML.
- A new run ID means asset URLs the browser has never seen, so nothing comes from the cache. Within one load, the hinted URL and the page's URL still match, so the preload is reused.
- Passing the same `run` value yourself reuses the cached assets. That's a quick way to see a warm-cache load.

Valid run IDs match `[A-Za-z0-9_-]{1,64}`. Generated IDs are 26 characters (A–Z and 2–7). An invalid value is replaced, never copied into a `Link` header, so a crafted value can't inject content. The origin applies the same rule as a second check.

### Changing hints

- **Hint links:** edit the `Caddyfile` and run `caddy reload`. No rebuild is needed, because the links are configuration.
- **Module logic (Go code):** rebuild the binary with xcaddy, then restart Caddy. `caddy reload` does not pick up code changes. Run the module's tests with `go test ./...` from `caddy/earlyhints`.

## Synthetic delays (origin)

| Route | Delay | Cache-Control |
|---|---|---|
| `/` | `think` ms before sending HTML (default 1000, override with `?think=<ms>`, capped at 10000) | `no-store` |
| `/assets/style.css` | 1000 ms | `max-age=600` |
| `/assets/hero.svg` | 500 ms | `max-age=600` |

The HTML response also carries `Server-Timing: think;dur=<ms>`, and assets carry `Server-Timing: delay;dur=<ms>`.

- **Think time is the window Early Hints can use.** Without hints, the browser finds the assets only after the HTML arrives. With hints, it fetches them while the origin is still "rendering".
- **Hinted assets must be fresh in the HTTP cache.** Chrome stores Early Hints preloads in its HTTP cache, and the page reads them from there. With `no-store`, no cache headers, or only an `ETag`, Chrome requests the asset a second time and the gain is lost. Only a `max-age` (or another freshness lifetime) lets the page reuse the preload.
- **`max-age` must outlast the think time.** The preload has to still be fresh when the HTML arrives and the page asks for the asset. Run IDs keep separate loads from sharing cached copies, so a long lifetime (600 s) is safe and covers any `think` value.
- **Request logging:** the origin logs each request when it arrives and when it finishes, with millisecond timestamps, the path, `sec-fetch-dest` and the elapsed time.

Asset delays and cache lifetimes are set in `origin/server.ts`.

## Page content

Current:

- `<link rel="stylesheet" href="/assets/style.css{{assetQuery}}">` in `<head>`, so it blocks rendering.
- `<img src="/assets/hero.svg{{assetQuery}}" width="1200" height="600">` as the Largest Contentful Paint (LCP) element.

The origin replaces `{{assetQuery}}` with `?run=<id>` for a valid run ID, or with nothing.

Still to add:

- A banner that reads "Early Hints: ON" or "Early Hints: OFF", with a link that flips `fast` and keeps `think`. The link should leave out `run`, so the module gives each load a new ID.
- A small inline timing readout showing First Contentful Paint (FCP), LCP, and the start time of `style.css` relative to the HTML response start (`responseStart`). It is rendered into the page so two tabs can be compared at a glance, and nothing is sent anywhere.

## Setup

Prerequisites:

- Node.js
- Go
- xcaddy: `go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest`

Build the custom Caddy binary from the repository root:

```
xcaddy build v2.11.9 --with github.com/dmfischer/early-hints-demo/caddy/earlyhints=./caddy/earlyhints
./caddy list-modules | grep early_hints     # should print http.handlers.early_hints
```

The output is `caddy` (or `caddy.exe` on Windows) in the repository root, and is ignored by git.

Trust Caddy's local certificate once:

```
./caddy trust
```

## Running

```
# terminal 1
cd origin
npm install
npm run dev          # origin on http://127.0.0.1:3000

# terminal 2, from the repository root
./caddy run          # reads ./Caddyfile, serves https://localhost:8443
```

Then open these two URLs:

- `https://localhost:8443/?fast=0`
- `https://localhost:8443/?fast=1`

Each load gets a new run ID, so you can reload as often as you like, with no private window and no clearing the cache. To see a warm-cache load, pass the same run ID twice, for example `?fast=1&run=warm1`.

## Verification

1. **Protocol check with curl**

   ```
   curl -sk --http2 -o /dev/null -D - -H "Sec-Fetch-Dest: document" "https://localhost:8443/?fast=1"
   ```

   Expected: `HTTP/2 103` with `link:` headers whose URLs end in `?run=<id>`, then `HTTP/2 200` after the think time, with no `link:` header on the `200`. With `fast=0`, or without the `Sec-Fetch-Dest` header, only the `200` appears.

   On Windows, use Git Bash's `curl` (or pass `-o NUL`). The built-in `curl.exe` has no HTTP/2 support and fails Caddy's certificate revocation check.

2. **Origin log**
   - The page request shows a single `run=<id>`, even when you didn't pass one.
   - Hints on: `style.css` and `hero.svg` are requested with that same `run` ID a few milliseconds after the page request, and each is requested **once**.
   - Hints off: both are requested only after the HTML response finishes.
   - An asset requested twice with hints on means the preload was not reused. Check its `Cache-Control`, and that the asset's `run` matches the page's.
   - No asset requests at all means the assets came from the cache, which only happens if you passed a `run` ID that was already used.

3. **Chrome DevTools Network panel**
   With hints on, the Initiator column shows `early-hints`, and the asset bars overlap the document's waiting time in the waterfall. Keep "Disable cache" off, because it bypasses the cache that preloads rely on.

4. **Expected timings with the defaults** (think 1000 ms, CSS 1000 ms, image 500 ms)
   - Hints off: first paint at about 2000 ms (think time, then CSS).
   - Hints on: first paint at about 1000 ms, because the CSS and image finish during think time.

5. **Control case**
   With `?think=0` the gain should mostly disappear. This shows that the benefit depends on server think time.

## Out of scope

- Learning hints from real traffic or from the origin's `Link` headers
- A separate hint service
- Beacons, data collection and dashboards
- Automatic A/B assignment
- Automated runs (for example with Playwright)
- Experiments with preconnect, fonts, extra 103 responses or over-hinting

Any of these can be added later on top of the MVP.
