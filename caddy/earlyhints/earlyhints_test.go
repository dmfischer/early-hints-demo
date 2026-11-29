package earlyhints

import (
	"net/http/httptest"
	"testing"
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

func TestRunID(t *testing.T) {
	h := EarlyHints{CacheBustParam: "run"}
	tests := []struct {
		query, want string
	}{
		{"run=abc-123_X", "abc-123_X"},
		{"", ""},
		{"run=", ""},
		{"run=a%3Eb", ""},       // ">" would break out of the <url>
		{"run=a%2Cb", ""},       // "," would start a second link
		{"run=a%0D%0Ab", ""},    // CR/LF
		{"run=" + long(65), ""}, // too long
		{"run=" + long(64), long(64)},
	}
	for _, tt := range tests {
		r := httptest.NewRequest("GET", "/?"+tt.query, nil)
		if got := h.runID(r); got != tt.want {
			t.Errorf("runID(%q) = %q, want %q", tt.query, got, tt.want)
		}
	}

	off := EarlyHints{}
	if got := off.runID(httptest.NewRequest("GET", "/?run=abc", nil)); got != "" {
		t.Errorf("runID with cache busting off = %q, want empty", got)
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
