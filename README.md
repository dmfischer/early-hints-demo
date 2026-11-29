# early-hints-demo

A local lab for seeing what `103 Early Hints` does to page load time.

Caddy sits in front of a deliberately slow Node origin. A custom Caddy module can send a 103 with `Link: rel=preload` headers while the origin is still "thinking", so the browser can fetch the page's CSS and hero image before the HTML arrives. A query parameter switches hints on and off, so the same page can be compared both ways.

```
Browser ──h2/TLS──▶ Caddy https://localhost:8443 ──▶ origin http://127.0.0.1:3000
                     └─ early_hints module: 103 + Link headers when ?eh=1
```

## Current state

| Part | State |
|---|---|
| HTTPS proxy over HTTP/2 on `https://localhost:8443` | Done |
| Origin with synthetic delays (HTML, CSS, image) and request logging | Done |
| `early_hints` Caddy module with an on/off toggle (`?eh=1`) | Done |
| Per-load cache busting with run IDs (`?run=<id>`) | Done |
| Page banner with toggle link and on-page timing readout | Not started |

## Repository layout

| Path | What it is |
|---|---|
| `Caddyfile` | Caddy config: HTTPS site, `early_hints` block, reverse proxy to the origin |
| `caddy/earlyhints/` | The `early_hints` Caddy module (Go), its tests and [README](caddy/earlyhints/README.md) |
| `origin/` | Node + TypeScript origin server, page and assets |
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

Rebuild Caddy after changing the Go code. Changes to the `Caddyfile` only need `./caddy reload`.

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
| `eh=1` | Send a 103 Early Hints response (off by default) |
| `think=<ms>` | Origin delay before sending the HTML (default 1000, max 10000) |
| `run=<id>` | Adds `?run=<id>` to the asset URLs in both the hints and the HTML, so a new ID means a cold cache for these assets. Allowed characters: letters, digits, `-`, `_` (up to 64). |

Compare, using a new `run` ID for every load:

- `https://localhost:8443/?eh=0&run=off1`
- `https://localhost:8443/?eh=1&run=on1`

With the default delays (think 1000 ms, CSS 1000 ms, image 500 ms), expect first paint at about 2000 ms with hints off and about 1000 ms with hints on.

## Checking that hints work

- **curl:** `curl -sk --http2 -o /dev/null -D - -H "Sec-Fetch-Dest: document" "https://localhost:8443/?eh=1&run=x1"` shows `HTTP/2 103` with `link:` headers, then `HTTP/2 200`.
- **Origin log:** with hints on, each asset is requested once, a few milliseconds after the page request and before the HTML finishes.
- **Chrome DevTools:** the Network panel's Initiator column shows `early-hints` for the hinted assets.

See [docs/mvp-plan.md](docs/mvp-plan.md) for full verification steps.

## Things that break Early Hints

- **Uncacheable hinted assets.** Chrome stores preloads in its HTTP cache. With `no-store`, no cache headers, or only an `ETag`, Chrome downloads the asset a second time. The hinted assets use `max-age=600`, and run IDs keep separate loads apart.
- **Plain HTTP/1.1.** Chrome ignores a 103 over HTTP/1.1, which is why Caddy serves HTTPS with HTTP/2.
- **More than one 103.** Chrome uses only the first one, so the origin must not send its own.
- **Caddy's `encode` directive.** It is known to swallow 103 responses.
- **Windows' built-in `curl.exe`.** It has no HTTP/2 support. Use Git Bash's `curl` instead.
