# early_hints Caddy module

A Caddy HTTP handler that sends a `103 Early Hints` response with fixed `Link` headers, then passes the request on to the next handler (usually `reverse_proxy`).

Hints are sent only when all of these are true:

- the method is `GET`
- `Sec-Fetch-Dest` is `document` (a page navigation)
- the toggle query parameter is `1` (`?eh=1` by default)

The `Link` headers are removed again after the 103, so the final response is exactly what the origin sent.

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

When `cache_bust_param` is set (for example to `run`) and the page URL has a valid value for it (`?eh=1&run=a1b2`), the module appends `run=a1b2` to the URL of every hinted link:

```
</assets/style.css?run=a1b2>; rel=preload; as=style
```

The origin must put the same parameter on the asset URLs in its HTML, so the browser can match the page's requests to the preloads. Each new run ID therefore gives asset URLs that are not in the browser cache yet. The hinted assets can have a long `max-age` without later loads being served from cache.

Valid values match `[A-Za-z0-9_-]{1,64}`. Any other value is ignored and the links are sent unchanged, so a crafted query string cannot inject content into the `Link` header. The origin must apply the same rule so both sides agree.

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

The `=./caddy/earlyhints` part makes xcaddy use the local source instead of downloading the module. Rebuild after any Go change. `caddy reload` only reloads the Caddyfile.

## Tests

```
cd caddy/earlyhints
go test ./...
```

## Notes

- Hinted assets must be fresh in the HTTP cache (for example `Cache-Control: max-age=60`). Chrome stores Early Hints preloads in the HTTP cache. With `no-store`, no cache headers, or only an `ETag`, it requests the asset again and the gain is lost.
- Don't also send a 103 from the origin. Chrome only uses the first 103 it receives.
- Don't use the `encode` directive in the same site. It is known to swallow 103 responses.
