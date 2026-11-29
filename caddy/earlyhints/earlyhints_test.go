package earlyhints

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
)

func TestWithQuery(t *testing.T) {
	tests := []struct {
		name, link, key, value, want string
	}{
		{"adds query", "</a.css>; rel=preload; as=style", "run", "x1", "</a.css?run=x1>; rel=preload; as=style"},
		{"appends to existing query", "</a.css?v=2>; rel=preload", "run", "x1", "</a.css?v=2&run=x1>; rel=preload"},
		{"no params after url", "</a.css>", "run", "x1", "</a.css?run=x1>"},
		{"empty value leaves link", "</a.css>; rel=preload", "run", "", "</a.css>; rel=preload"},
		{"empty key leaves link", "</a.css>; rel=preload", "", "x1", "</a.css>; rel=preload"},
		{"malformed link unchanged", "/a.css; rel=preload", "run", "x1", "/a.css; rel=preload"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := withQuery(tt.link, tt.key, tt.value); got != tt.want {
				t.Errorf("withQuery() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestGetRunIDKeepsValidID(t *testing.T) {
	h := EarlyHints{CacheBustParam: "run"}
	for _, id := range []string{"abc-123_X", long(64)} {
		r := httptest.NewRequest("GET", "/?fast=1&run="+id, nil)
		before := r.URL.RawQuery

		if got := h.getRunID(r); got != id {
			t.Errorf("getRunID() = %q, want %q", got, id)
		}
		if r.URL.RawQuery != before {
			t.Errorf("URL changed to %q, want it left as %q", r.URL.RawQuery, before)
		}
	}
}

func TestGetRunIDGeneratesAndSetsID(t *testing.T) {
	h := EarlyHints{CacheBustParam: "run"}
	tests := []struct {
		name, query string
	}{
		{"missing", "fast=1&think=500"},
		{"empty", "fast=1&run="},
		{"breaks out of <url>", "run=a%3Eb"},  // ">"
		{"starts a second link", "run=a%2Cb"}, // ","
		{"CR/LF", "run=a%0D%0Ab"},
		{"too long", "run=" + long(65)},
		{"invalid first of two", "run=a%3Eb&run=ok"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/?"+tt.query, nil)
			original := httptest.NewRequest("GET", "/?"+tt.query, nil).URL.Query()

			got := h.getRunID(r)
			if !validRunID.MatchString(got) {
				t.Fatalf("getRunID() = %q, not a valid run ID", got)
			}

			// The origin must see exactly the ID the hints use, once.
			q := r.URL.Query()
			if vals := q["run"]; len(vals) != 1 || vals[0] != got {
				t.Errorf("URL run values = %q, want exactly [%q]", vals, got)
			}
			// Other parameters must survive the rewrite.
			for key, vals := range original {
				if key == "run" {
					continue
				}
				if q.Get(key) != vals[0] {
					t.Errorf("param %q = %q after rewrite, want %q", key, q.Get(key), vals[0])
				}
			}
		})
	}
}

func TestGetRunIDIsUniquePerRequest(t *testing.T) {
	h := EarlyHints{CacheBustParam: "run"}
	a := h.getRunID(httptest.NewRequest("GET", "/", nil))
	b := h.getRunID(httptest.NewRequest("GET", "/", nil))
	if a == b {
		t.Errorf("two requests got the same generated run ID %q", a)
	}
}

func TestGetRunIDOffLeavesURLAlone(t *testing.T) {
	h := EarlyHints{} // no cache_bust_param
	r := httptest.NewRequest("GET", "/?fast=1&run=abc", nil)
	before := r.URL.RawQuery

	if got := h.getRunID(r); got != "" {
		t.Errorf("getRunID() with cache busting off = %q, want empty", got)
	}
	if r.URL.RawQuery != before {
		t.Errorf("URL changed to %q, want it left as %q", r.URL.RawQuery, before)
	}
}

// earlyHintsRecorder captures the Link headers present when a 103 is written.
type earlyHintsRecorder struct {
	*httptest.ResponseRecorder
	hintLinks []string
}

func (rec *earlyHintsRecorder) WriteHeader(code int) {
	if code == http.StatusEarlyHints {
		rec.hintLinks = append([]string(nil), rec.Header().Values("Link")...)
		return
	}
	rec.ResponseRecorder.WriteHeader(code)
}

func TestServeHTTPHintsMatchOriginURL(t *testing.T) {
	h := EarlyHints{
		Links:          []string{"</assets/style.css>; rel=preload; as=style"},
		ToggleParam:    "fast",
		CacheBustParam: "run",
	}

	tests := []struct {
		name, query string
		wantHint    bool
	}{
		{"hints on, generated ID", "fast=1", true},
		{"hints on, given ID", "fast=1&run=given1", true},
		{"hints off, still gets an ID", "fast=0", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/?"+tt.query, nil)
			r.Header.Set("Sec-Fetch-Dest", "document")
			rec := &earlyHintsRecorder{ResponseRecorder: httptest.NewRecorder()}

			var originRun string
			next := caddyhttp.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
				originRun = r.URL.Query().Get("run")
				if w.Header().Get("Link") != "" {
					t.Error("Link header leaked into the final response")
				}
				w.WriteHeader(http.StatusOK)
				return nil
			})

			if err := h.ServeHTTP(rec, r, next); err != nil {
				t.Fatal(err)
			}
			if !validRunID.MatchString(originRun) {
				t.Fatalf("origin saw run=%q, want a valid run ID", originRun)
			}

			if !tt.wantHint {
				if rec.hintLinks != nil {
					t.Errorf("sent a 103 with %q, want none", rec.hintLinks)
				}
				return
			}
			want := "</assets/style.css?run=" + originRun + ">; rel=preload; as=style"
			if len(rec.hintLinks) != 1 || rec.hintLinks[0] != want {
				t.Errorf("103 Link = %q, want [%q]", rec.hintLinks, want)
			}
		})
	}
}

func TestShouldHint(t *testing.T) {
	h := EarlyHints{ToggleParam: "eh"}
	tests := []struct {
		name, method, target, dest string
		want                       bool
	}{
		{"on", "GET", "/?eh=1", "document", true},
		{"off", "GET", "/?eh=0", "document", false},
		{"missing toggle", "GET", "/", "document", false},
		{"not a navigation", "GET", "/?eh=1", "style", false},
		{"no fetch metadata", "GET", "/?eh=1", "", false},
		{"post", "POST", "/?eh=1", "document", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.target, nil)
			if tt.dest != "" {
				r.Header.Set("Sec-Fetch-Dest", tt.dest)
			}
			if got := h.shouldHint(r); got != tt.want {
				t.Errorf("shouldHint() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestValidateRejectsMalformedLink(t *testing.T) {
	h := EarlyHints{Links: []string{"/a.css; rel=preload"}}
	if err := h.Validate(); err == nil {
		t.Error("Validate() accepted a link without <url>")
	}
}

func long(n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = 'a'
	}
	return string(b)
}
