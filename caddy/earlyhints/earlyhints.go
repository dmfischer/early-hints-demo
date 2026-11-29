// Package earlyhints is a Caddy HTTP handler that sends a 103 Early Hints
// response with a fixed set of Link headers before the request continues to
// the next handler (usually reverse_proxy).
//
// Hints are sent only for GET page navigations that opt in with a query
// parameter (?eh=1 by default), so the same page can be loaded with and
// without hints.
package earlyhints

import (
	"fmt"
	"net/http"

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

// EarlyHints sends a 103 Early Hints response for opted-in page navigations.
type EarlyHints struct {
	// Links are the Link header values sent in the 103, for example
	// `</assets/style.css>; rel=preload; as=style`.
	Links []string `json:"links,omitempty"`

	// ToggleParam is the query parameter that turns hints on when set to "1".
	// Defaults to "eh".
	ToggleParam string `json:"toggle_param,omitempty"`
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
	return nil
}

// ServeHTTP sends the 103 when the request qualifies, then calls the next handler.
func (h EarlyHints) ServeHTTP(w http.ResponseWriter, r *http.Request, next caddyhttp.Handler) error {
	if h.shouldHint(r) {
		header := w.Header()
		for _, link := range h.Links {
			header.Add("Link", link)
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

// UnmarshalCaddyfile parses:
//
//	early_hints {
//		link "</assets/style.css>; rel=preload; as=style"
//		toggle_param eh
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
