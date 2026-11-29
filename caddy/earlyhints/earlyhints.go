// Package earlyhints is a Caddy HTTP handler that sends a 103 Early Hints
// response with a fixed set of Link headers before the request continues to
// the next handler (usually reverse_proxy).
//
// Hints are sent only for GET page navigations that opt in with a query
// parameter (?eh=1 by default), so the same page can be loaded with and
// without hints.
//
// With cache_bust_param set (for example to "run"), every page load gets a run
// ID: a valid ?run=<id> from the page URL is kept, otherwise a random one is
// generated and added to the URL before it reaches the origin. The ID is
// appended to every hinted URL, and the origin adds the same ID to the page's
// asset URLs, so each load uses asset URLs that are not in the browser cache.
package earlyhints

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
)

func init() {
	caddy.RegisterModule(EarlyHints{})
	httpcaddyfile.RegisterHandlerDirective("early_hints", parseCaddyfile)
	httpcaddyfile.RegisterDirectiveOrder("early_hints", httpcaddyfile.Before, "reverse_proxy")
}

const defaultToggleParam = "eh"

// validRunID limits cache-busting values to characters that are safe in a URL
// and a Link header, so a crafted query string cannot inject header content.
var validRunID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// EarlyHints sends a 103 Early Hints response for opted-in page navigations.
type EarlyHints struct {
	// Links are the Link header values sent in the 103, for example
	// `</assets/style.css>; rel=preload; as=style`.
	Links []string `json:"links,omitempty"`

	// ToggleParam is the query parameter that turns hints on when set to "1".
	// Defaults to "eh".
	ToggleParam string `json:"toggle_param,omitempty"`

	// CacheBustParam is an optional query parameter (for example "run"). When set,
	// each request keeps a valid value for it from its URL, or gets a newly
	// generated one set on its URL, and "<param>=<value>" is appended to the URL
	// of every hinted link. Valid values match [A-Za-z0-9_-]{1,64}; an invalid
	// value is replaced. Leave it empty to turn cache busting off.
	CacheBustParam string `json:"cache_bust_param,omitempty"`
}

// CaddyModule returns the Caddy module information.
func (EarlyHints) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "http.handlers.early_hints",
		New: func() caddy.Module { return new(EarlyHints) },
	}
}

// Provision sets defaults.
func (h *EarlyHints) Provision(caddy.Context) error {
	if h.ToggleParam == "" {
		h.ToggleParam = defaultToggleParam
	}
	return nil
}

// Validate checks the configuration.
func (h *EarlyHints) Validate() error {
	if len(h.Links) == 0 {
		return fmt.Errorf("early_hints: at least one link is required")
	}
	for _, link := range h.Links {
		if _, _, ok := splitLink(link); !ok {
			return fmt.Errorf("early_hints: link must start with <url>: %q", link)
		}
	}
	return nil
}

// ServeHTTP sends the 103 when the request qualifies, then calls the next handler.
func (h EarlyHints) ServeHTTP(w http.ResponseWriter, r *http.Request, next caddyhttp.Handler) error {
	runID := h.getRunID(r)

	if h.shouldHint(r) {
		header := w.Header()
		for _, link := range h.Links {
			header.Add("Link", withQuery(link, h.CacheBustParam, runID))
		}
		// A 1xx response does not end the response; the final status comes later.
		w.WriteHeader(http.StatusEarlyHints)
		// Keep the final response identical to what the origin sends.
		header.Del("Link")
	}
	return next.ServeHTTP(w, r)
}

// shouldHint reports whether this request is an opted-in page navigation.
func (h EarlyHints) shouldHint(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if r.Header.Get("Sec-Fetch-Dest") != "document" {
		return false
	}
	return r.URL.Query().Get(h.ToggleParam) == "1"
}

// getRunID returns the run ID for this request. A valid run ID already in the
// URL query is kept. Otherwise a new one is generated and set on the request
// URL (replacing any invalid value), so the origin sees exactly the ID that the
// hints use. When cache busting is off it returns "" and leaves the URL alone.
func (h EarlyHints) getRunID(r *http.Request) string {
	if h.CacheBustParam == "" {
		return ""
	}

	q := r.URL.Query()
	if existing := q.Get(h.CacheBustParam); validRunID.MatchString(existing) {
		return existing
	}

	runID := rand.Text()
	q.Set(h.CacheBustParam, runID)
	r.URL.RawQuery = q.Encode()

	return runID
}

// splitLink splits a Link header value of the form "<url>; params" into the
// URL and the rest (including the leading ";" if present).
func splitLink(link string) (url, rest string, ok bool) {
	if !strings.HasPrefix(link, "<") {
		return "", "", false
	}
	end := strings.IndexByte(link, '>')
	if end < 0 {
		return "", "", false
	}
	return link[1:end], link[end+1:], true
}

// withQuery appends key=value to the URL inside a Link header value. It returns
// the link unchanged when key or value is empty.
func withQuery(link, key, value string) string {
	if key == "" || value == "" {
		return link
	}
	url, rest, ok := splitLink(link)
	if !ok {
		return link
	}
	sep := "?"
	if strings.Contains(url, "?") {
		sep = "&"
	}
	return "<" + url + sep + key + "=" + value + ">" + rest
}

// UnmarshalCaddyfile parses:
//
//	early_hints {
//		link "</assets/style.css>; rel=preload; as=style"
//		toggle_param eh
//		cache_bust_param run
//	}
func (h *EarlyHints) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	d.Next() // consume the directive name
	if d.NextArg() {
		return d.ArgErr()
	}
	for d.NextBlock(0) {
		switch d.Val() {
		case "link":
			if !d.NextArg() {
				return d.ArgErr()
			}
			h.Links = append(h.Links, d.Val())
			if d.NextArg() {
				return d.Errf("link takes one argument; quote the whole header value")
			}
		case "toggle_param":
			if !d.NextArg() {
				return d.ArgErr()
			}
			h.ToggleParam = d.Val()
			if d.NextArg() {
				return d.ArgErr()
			}
		case "cache_bust_param":
			if !d.NextArg() {
				return d.ArgErr()
			}
			h.CacheBustParam = d.Val()
			if d.NextArg() {
				return d.ArgErr()
			}
		default:
			return d.Errf("unrecognized early_hints option: %s", d.Val())
		}
	}
	return nil
}

func parseCaddyfile(helper httpcaddyfile.Helper) (caddyhttp.MiddlewareHandler, error) {
	var h EarlyHints
	err := h.UnmarshalCaddyfile(helper.Dispenser)
	return &h, err
}

// Interface guards.
var (
	_ caddy.Provisioner           = (*EarlyHints)(nil)
	_ caddy.Validator             = (*EarlyHints)(nil)
	_ caddyhttp.MiddlewareHandler = (*EarlyHints)(nil)
	_ caddyfile.Unmarshaler       = (*EarlyHints)(nil)
)
