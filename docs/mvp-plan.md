# Early Hints MVP Plan

A minimal lab for comparing page loads with and without a `103 Early Hints` response. Caddy is the proxy and sends a hardcoded hint. The origin is a small Node server with synthetic delays. A query parameter switches hints on and off.

## Goal

Load the same page in two modes through Caddy and see the difference:

- **Hints on:** Caddy sends a `103 Early Hints` with a fixed `Link` header right away, then forwards the origin's slow `200`.
- **Hints off:** Caddy forwards the `200` only.

The origin has no knowledge of Early Hints.

## Architecture

```
Browser ──h2/TLS──▶ Caddy https://localhost:8443 ──http/1.1──▶ origin http://127.0.0.1:3000
                     │
                     └─ on a page navigation with ?eh=1: send 103 with a hardcoded Link header, then proxy
```

Constraints:

- **HTTPS and HTTP/2 are required.** Chrome ignores a 103 sent over plain HTTP/1.1. Caddy serves `https://localhost:8443` with its local certificate authority. Run `caddy trust` once (with administrator or sudo rights) so the browser trusts the certificate.
- **Pin the protocols to `h1 h2`.** This keeps the protocol the same across runs, with no switching to HTTP/3.
- **Do not use the `encode` directive.** It is known to swallow 103 responses.

## Toggle

The toggle is a query parameter: `?eh=1` turns hints on. Leaving it out, or using `?eh=0`, turns them off.

- It is stateless and visible in the URL.
- Both modes can be open side by side in two tabs.
- curl can test either mode without cookies.

Caddy matches a `GET` that has `eh=1` and `Sec-Fetch-Dest: document`. For a match it:

1. sets the `Link` header,
2. sends `respond 103` (a 1xx response does not end the handler chain),
3. removes `Link` so the final `200` matches what the origin sent,
4. proxies to the origin.

Every request goes through `reverse_proxy` to the origin.

### Hardcoded hint

```
</assets/style.css>; rel=preload; as=style,
</assets/hero.svg>; rel=preload; as=image; fetchpriority=high
```

## Synthetic delays (origin)

| Route | Delay | Headers |
|---|---|---|
| `/` | `think` ms before sending HTML (default 800, override with `?think=<ms>`) | `cache-control: no-store`, `server-timing: think;dur=<ms>` |
| `/assets/style.css` | 300 ms | `cache-control: no-store` |
| `/assets/hero.svg` | 400 ms | `cache-control: no-store` |

- **Think time is the window Early Hints can use.** Without hints, the browser finds the CSS only after the HTML arrives. With hints, it fetches the CSS while the origin is still "rendering".
- **Assets use `no-store`** so a cached copy doesn't make later loads look fast. Check early that Chrome still uses the hinted response with `no-store`. If it does not, use a fresh private window for each run instead.
- **Request logging:** the origin logs each request with a millisecond timestamp, the path and `sec-fetch-dest`. This log is the clearest evidence that hints work.

Asset delays can be set with environment variables, but the defaults above are enough for the MVP.

## Page content

- `<link rel="stylesheet" href="/assets/style.css">` in `<head>`, so it blocks rendering.
- `<img src="/assets/hero.svg" width="…" height="…">` as the Largest Contentful Paint (LCP) element.
- A banner that reads "Early Hints: ON" or "Early Hints: OFF", with a link that flips `eh` and keeps `think`.
- A small inline timing readout showing:
  - First Contentful Paint (FCP)
  - LCP
  - the start time of `style.css` compared with the start of the HTML response (`responseStart`)

The readout is rendered into the page so two tabs can be compared at a glance. Nothing is sent anywhere.

## Verification

1. **Protocol check with curl**

   ```
   curl -sk --http2 -o /dev/null -D - "https://localhost:8443/?eh=1&think=800"
   ```

   Expected: `HTTP/2 103` with a `link:` header, then `HTTP/2 200` about 800 ms later. Without `eh=1`, only the `200` appears. On Windows, use `-o NUL`.

2. **Timing check in the origin log**
   With hints on, the requests for `style.css` and `hero.svg` arrive *before* the HTML response finishes. With hints off, they arrive after it.

3. **Chrome DevTools Network panel**
   With hints on, the Initiator column shows `early-hints`, and the CSS bar overlaps the document's waiting time in the waterfall.

4. **On-page readout**
   Expected FCP: about 1100 ms with hints off (think time plus CSS) and about 800 ms with hints on (the CSS finishes during think time).

5. **Control case**
   With `think=0` the gain should mostly disappear. This shows that the benefit depends on server think time.

## Files

| File | Change |
|---|---|
| `Caddyfile` | HTTPS site on :8443, `protocols h1 h2`, the `eh=1` matcher with the 103, `reverse_proxy` to the origin |
| `origin/server.ts` | `think` delay on `/`, `/assets/*` routes with per-file delays, request logging |
| `origin/index.html` | stylesheet, hero image, banner with toggle link, inline timing readout |
| `origin/assets/style.css` | new |
| `origin/assets/hero.svg` | new |

## Running

```
# terminal 1
cd origin
npm install
npm run dev          # origin on http://127.0.0.1:3000

# terminal 2, from the repo root
caddy run            # reads ./Caddyfile, serves https://localhost:8443
```

Then open these two URLs:

- `https://localhost:8443/?eh=0`
- `https://localhost:8443/?eh=1`

## Out of scope

- Learning hints from real traffic
- A separate hint service
- Beacons, data collection and dashboards
- Automatic A/B assignment
- Automated runs (for example with Playwright)
- Experiments with preconnect, fonts, extra 103 responses or over-hinting

Any of these can be added later on top of the MVP.
