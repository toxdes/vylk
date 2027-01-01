package ai

import (
	"context"
	"encoding/json"
	"go/build"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A provider that answers with whatever a test makes of the request.
type scriptedProvider func(request string) (body, contentType string)

func (p scriptedProvider) RoundTrip(r *http.Request) (*http.Response, error) {
	var request []byte
	if r.Body != nil {
		request, _ = io.ReadAll(r.Body)
	}
	body, contentType := p(string(request))
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {contentType}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func completionOf(content string) string {
	data, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": content}, "finish_reason": "stop"}}})
	return string(data)
}

func scriptedManager(provider scriptedProvider) (*Manager, SectionCall) {
	m := NewManager(1)
	m.Provider.client = &http.Client{Transport: provider}
	return m, func(ctx context.Context, c Configuration, messages []Message, _, _, _ string) (Reply, error) {
		reply, _, _, err := m.Provider.Complete(ctx, c, messages, 0)
		return reply, err
	}
}

var scriptedConfiguration = Configuration{URL: "http://provider.test/v1", Model: "m", ContextTokens: 200000}

func startScripted(m *Manager, source string, call SectionCall) (Session, error) {
	s, err := m.Create("owner", "note", "note", source, scriptedConfiguration)
	if err != nil {
		return s, err
	}
	p, err := m.PlanTurn(s.ID, "owner", "add the hours", s.Version)
	if err != nil {
		return s, err
	}
	_, err = m.StartJob(s.ID, "owner", p.ID, s.Version, call)
	return s, err
}

// Patterns that read to the end of the text for each match, or keep a hundred thousand
// states for each character.
var slowPatterns = []string{`(?s)\w.*\x00|\w`, strings.Repeat(`.{0,1000}`, 100) + `\x00`}

func TestSlowSearchesEnd(t *testing.T) {
	t.Parallel()
	source := strings.Repeat("- 0900-1030: Standup with the team, then reviews.\n", 20000)
	for _, pattern := range slowPatterns {
		t.Run(pattern[:9], func(t *testing.T) {
			t.Parallel()
			calls := make([]ToolCall, maxToolCalls)
			for i := range calls {
				calls[i] = ToolCall{Name: toolSearch, Pattern: pattern}
			}
			started := time.Now()
			results := newTurnTools(source, "note").run(t.Context(), calls, 1<<20)
			if elapsed := time.Since(started); elapsed > 3*maxToolRoundTime {
				t.Errorf("a round took %s", elapsed)
			}
			if first := results[0]; first.Error != toolTimeError || first.Count != nil || first.Matches != nil {
				t.Errorf("result = %+v, want only the time error", first)
			}
		})
	}
	quick := newTurnTools(source, "note").run(t.Context(), []ToolCall{{Name: toolSearch, Pattern: `\d{4}-\d{4}`}}, 1<<20)[0]
	if quick.Error != "" || *quick.Count != 20000 {
		t.Errorf("a plain search in a 1 MiB note = %+v", quick.Error)
	}
}

func TestCancelEndsASearch(t *testing.T) {
	t.Parallel()
	arguments, _ := json.Marshal(slowPatterns[0])
	asked := make(chan struct{}, 64)
	m, call := scriptedManager(func(string) (string, string) {
		asked <- struct{}{}
		return completionOf(`{"answer":"","changes":[],"tools":[{"name":"search","pattern":` + string(arguments) + `,"ignore_case":false,"start":0,"end":0}]}`), "application/json"
	})
	t.Cleanup(m.Stop)
	s, err := startScripted(m, strings.Repeat("- 0900-1030: Standup with the team, then reviews.\n", 2000), call)
	if err != nil {
		t.Fatal(err)
	}
	<-asked
	time.Sleep(100 * time.Millisecond)
	if err := m.CancelJob(s.ID, "owner"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), maxToolRoundTime/2)
	defer cancel()
	release, err := m.acquire(ctx)
	if err != nil {
		t.Fatal("a cancelled search still holds the only AI slot")
	}
	release()
}

func TestPanicFailsOnlyItsRequest(t *testing.T) {
	t.Parallel()
	m, call := scriptedManager(func(string) (string, string) {
		return completionOf(`{"answer":"Fine.","changes":[]}`), "application/json"
	})
	t.Cleanup(m.Stop)
	s, err := startScripted(m, "text", func(context.Context, Configuration, []Message, string, string, string) (Reply, error) {
		panic("bad reply")
	})
	if err != nil {
		t.Fatal(err)
	}
	if j := waitJob(t, m, s.ID); j.Status != "failed" || !strings.Contains(j.Error, errInternal.Error()) {
		t.Fatalf("job = %+v", j)
	}
	if s, err = startScripted(m, "text", call); err != nil {
		t.Fatal(err)
	}
	if j := waitJob(t, m, s.ID); j.Status != "completed" {
		t.Fatalf("the next job = %+v", j)
	}
}

// The model's words reach this package only. What it must never gain is a way to other
// notes, keys, files or programs.
func TestPackageHasNoReachBeyondSharedText(t *testing.T) {
	t.Parallel()
	pkg, err := build.ImportDir(".", 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range pkg.Imports {
		first, _, _ := strings.Cut(path, "/")
		switch {
		case first == "vylk", strings.Contains(first, ".") && !strings.HasPrefix(path, "github.com/yuin/goldmark/"),
			slices.Contains([]string{"os/exec", "database/sql", "plugin", "unsafe", "syscall", "text/template", "html/template"}, path):
			t.Errorf("internal/ai imports %s", path)
		}
	}
}

// Whatever a provider sends, through the whole reply path: no crash, no endless job, and
// no suggestion outside the shared text.
func FuzzProviderReply(f *testing.F) {
	replies := []string{
		`{"answer":"ok","changes":[{"id":"b0_0","before":"Time","after":"T"}],"tools":[]}`,
		`{"answer":"","changes":[],"tools":[{"name":"read","pattern":"","ignore_case":false,"start":-9223372036854775808,"end":9223372036854775807}]}`,
		`{"answer":"","changes":[],"tools":[{"name":"search","pattern":"(?i)a*","ignore_case":true,"start":0,"end":0},{"name":"outline"},{"name":"stats"}]}`,
		`{"answer":"","changes":[],"tools":[{"name":"edit_sections"}]}`,
		`{"answer":"","changes":[{"id":"b0_0","before":"first","after":"\u0000"}]}`,
	}
	for i, source := range []string{"# Time\n\n- 0900-1030: a\n- 1030-1200: b\n\n| a | b |\n|---|---|\n| x | y |\n", "\r\n\r\n🙂 Café\r\n> q\n>> r\n```go\nx\n```", "first\n\nsecond\n\nsecond"} {
		for _, reply := range replies {
			f.Add(source, reply, uint8(i))
		}
	}
	f.Fuzz(func(t *testing.T, source, reply string, transport uint8) {
		if len(source) > 1024 || len(reply) > 2048 || !ValidText(source, MaxSnapshot) {
			t.Skip()
		}
		m, call := scriptedManager(func(string) (string, string) {
			switch transport % 4 {
			case 1:
				return reply, "application/json"
			case 2:
				return reply, "text/event-stream"
			case 3:
				return `data: {"choices":[{"index":0,"delta":{"content":` + strconv.Quote(reply) + `},"finish_reason":"stop"}]}` + "\n\ndata: [DONE]\n\n", "text/event-stream"
			}
			return completionOf(reply), "application/json"
		})
		defer m.Stop()
		s, err := startScripted(m, source, call)
		if err != nil {
			t.Skip() // The text is refused before any request.
		}
		job, err := m.WaitJob(t.Context(), s.ID, "owner", 20*time.Second)
		if err != nil || job.Status == "running" || strings.Contains(job.Error, errInternal.Error()) {
			t.Fatalf("job = %+v, %v", job, err)
		}
		s, err = m.Metadata(s.ID, "owner")
		if err != nil {
			t.Fatal(err)
		}
		for _, h := range s.Hunks {
			if h.Start < 0 || h.End < h.Start || h.End > len(s.Draft) || s.Draft[h.Start:h.End] != h.Before {
				t.Fatalf("suggestion outside the shared text: %+v", h)
			}
		}
	})
}
