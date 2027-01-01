package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"vylk/internal/ai"
	"vylk/internal/store"
)

func enableAI(t *testing.T, a *app, enabled bool) {
	t.Helper()
	p, err := store.GetPrefs(a.db)
	if err != nil {
		t.Fatal(err)
	}
	p.AIEnabled = enabled
	if err := store.SavePrefs(a.db, p, nil); err != nil {
		t.Fatal(err)
	}
}

func TestAIAgentsAPI(t *testing.T) {
	a, request := aiTestClient(t)
	const path = "/api/ai/agents"
	valid := map[string]any{"name": "time", "prompt": "Add minutes.", "share_note": true}
	if w := request("POST", path, valid); w.Code != http.StatusForbidden {
		t.Fatal("saved an agent with AI off", w.Code)
	}
	enableAI(t, a, true)
	if w := request("GET", path, nil); strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal("a new server lists", w.Body)
	}
	decode := func(body []byte) (agent ai.Agent) {
		if err := json.Unmarshal(body, &agent); err != nil {
			t.Fatal(err)
		}
		return agent
	}
	w := request("POST", path, valid)
	if w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body)
	}
	agent := decode(w.Body.Bytes())
	if agent.Name != "time" || agent.Prompt != "Add minutes." || !agent.ShareNote || agent.Revision != 1 {
		t.Fatalf("saved %+v", agent)
	}
	for name, tc := range map[string]struct {
		method, path string
		body         map[string]any
		code         int
		error        string
	}{
		"name taken":    {"POST", path, valid, 409, "ai_agent_name_taken"},
		"bad name":      {"POST", path, map[string]any{"name": "Daily Time", "prompt": "x"}, 400, "invalid_ai_agent"},
		"empty prompt":  {"POST", path, map[string]any{"name": "other", "prompt": " "}, 400, "invalid_ai_agent"},
		"long prompt":   {"POST", path, map[string]any{"name": "other", "prompt": strings.Repeat("a", 16<<10+1)}, 400, "invalid_ai_agent"},
		"old revision":  {"PUT", path + "/" + agent.ID, map[string]any{"name": "time", "prompt": "x", "revision": 7}, 409, "ai_agent_changed"},
		"invalid ID":    {"PUT", path + "/no!pe", valid, 400, "ai_request_failed"},
		"missing agent": {"PUT", path + "/" + ai.ID(), map[string]any{"name": "ghost", "prompt": "x", "revision": 1}, 409, "ai_agent_changed"},
	} {
		if w := request(tc.method, tc.path, tc.body); w.Code != tc.code || !strings.Contains(w.Body.String(), tc.error) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	// The longest prompt fits also when JSON escapes every byte of it.
	w = request("PUT", path+"/"+agent.ID, `{"name":"daily","revision":1,"prompt":"`+strings.Repeat(`\u0041`, 16<<10)+`"}`)
	if w.Code != http.StatusOK || decode(w.Body.Bytes()).Revision != 2 {
		t.Fatal("update", w.Code, w.Body)
	}
	for i := 1; i < ai.MaxAgents; i++ {
		if w := request("POST", path, map[string]any{"name": fmt.Sprintf("agent%d", i), "prompt": "x"}); w.Code != http.StatusOK {
			t.Fatal(i, w.Code, w.Body)
		}
	}
	if w := request("POST", path, map[string]any{"name": "overflow", "prompt": "x"}); !strings.Contains(w.Body.String(), "ai_agent_limit") {
		t.Fatal("no limit", w.Code, w.Body)
	}
	for range 2 {
		if w := request("DELETE", path+"/"+agent.ID, nil); w.Code != http.StatusNoContent {
			t.Fatal("delete", w.Code, w.Body)
		}
	}
	// Turning AI off hides agents and keeps them.
	enableAI(t, a, false)
	if w := request("GET", path, nil); w.Code != http.StatusForbidden {
		t.Fatal("listed agents with AI off", w.Code)
	}
	if kept, err := store.AIAgents(a.db); err != nil || len(kept) != ai.MaxAgents-1 {
		t.Fatal("kept", len(kept), err)
	}
}
