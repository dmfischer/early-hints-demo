# early_hints Caddy module

A Caddy HTTP handler that sends a `103 Early Hints` response with fixed `Link` headers, then passes the request on to the next handler (usually `reverse_proxy`).

Hints are sent only when all of these are true:

- the method is `GET`
- `Sec-Fetch-Dest` is `document` (a page navigation)
- the toggle query parameter is `1` (`?eh=1` by default)

The `Link` headers are removed again after the 103, so the final response is exactly what the origin sent. This repository's `Caddyfile` sets `toggle_param fast`, so hints there are turned on with `?fast=1`.

## Caddyfile

```caddyfile
early_hints {
	link "</assets/style.css>; rel=preload; as=style"
	link "</assets/hero.svg>; rel=preload; as=image; fetchpriority=high"
	toggle_param eh          # optional, default "eh"
	cache_bust_param run     # optional, off by default
}
```

Quote each `link` value, since it contains spaces and semicolons. Put each `link` on its own line, with no commas between them. The directive is ordered before `reverse_proxy` automatically, so no global `order` option is needed.

### Cache busting (`cache_bust_param`)

When `cache_bust_param` is set (for example to `run`), every request gets a run ID, whether or not hints are sent:

1. If the URL already has a valid value (`?run=a1b2`), it is kept and the URL is not changed.
2. Otherwise the module generates a random ID (26 characters, A–Z and 2–7) and sets it on the request URL before passing it on. A missing or invalid value is replaced, so the origin always sees exactly one value.
3. When hints are sent, the ID is appended to the URL of every hinted link:

```
</assets/style.css?run=a1b2>; rel=preload; as=style
```

The origin reads `run` from the URL and must put the same parameter on the asset URLs in its HTML, so the browser can match the page's requests to the preloads. Each load therefore uses asset URLs that are not in the browser cache yet, and the hinted assets can have a long `max-age` without later loads being served from the cache. Pass a `run` value yourself to reuse it, for example to see a warm-cache load.

Valid values match `[A-Za-z0-9_-]{1,64}`. An invalid value is never copied into a `Link` header, so a crafted query string cannot inject content. The origin applies the same rule, but since the module always replaces invalid values, the origin only ever receives valid ones.

Leave `cache_bust_param` out to turn cache busting off. URLs and links are then sent unchanged.

## Build

Requires Go and [xcaddy](https://github.com/caddyserver/xcaddy):

```
go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest
```

From the repository root:

```
xcaddy build v2.11.9 --with github.com/dmfischer/early-hints-demo/caddy/earlyhints=./caddy/earlyhints
./caddy list-modules | grep early_hints     # should print http.handlers.early_hints
./caddy run
```

The `=./caddy/earlyhints` part makes xcaddy use the local source instead of downloading the module. Rebuild after any Go change, then restart Caddy. `caddy reload` only reloads the Caddyfile and keeps running the old code.

## Tests

```
cd caddy/earlyhints
go test ./...
```

The tests cover:

- adding the run ID to `Link` URLs
- when hints are sent
- keeping, generating and replacing run IDs
- leaving URLs alone when cache busting is off
- an end-to-end `ServeHTTP` check: the run ID in the 103 matches the one the origin receives, hints-off loads still get an ID, and `Link` does not leak into the final response

## Notes

- Hinted assets must be fresh in the HTTP cache (for example `Cache-Control: max-age=60`). Chrome stores Early Hints preloads in the HTTP cache. With `no-store`, no cache headers, or only an `ETag`, it requests the asset again and the gain is lost.
- Don't also send a 103 from the origin. Chrome only uses the first 103 it receives.
- Don't use the `encode` directive in the same site. It is known to swallow 103 responses.
