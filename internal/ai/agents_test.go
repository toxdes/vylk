package ai

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestAgentValidate(t *testing.T) {
	for _, name := range []string{"time", "daily-time", "v2", "zeit-übersicht", "समय", strings.Repeat("a", 32)} {
		if err := (Agent{Name: name, Prompt: "Do it."}).Validate(); err != nil {
			t.Errorf("%q: %v", name, err)
		}
	}
	for _, name := range []string{"", "Time", "daily time", "-a", "a-", "a/b", "a\x00", "a\xff", strings.Repeat("a", 33)} {
		if (Agent{Name: name, Prompt: "Do it."}).Validate() == nil {
			t.Errorf("accepted the name %q", name)
		}
	}
	for _, prompt := range []string{"", " \n", "a\x00", strings.Repeat("a", maxInstructions+1)} {
		if (Agent{Name: "time", Prompt: prompt}).Validate() == nil {
			t.Errorf("accepted a prompt of %d bytes", len(prompt))
		}
	}
}

// Every kind of request a turn can make carries the instructions, apart from the message.
func TestAgentTurnSendsInstructionsAndKeepsThemInHistory(t *testing.T) {
	m := NewManager()
	defer m.Stop()
	s, err := m.Create("owner", "note", "note", "- 9:00 to 9:30 rust\n", Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	// A reference in the instructions is text, not a request to revise suggestion 5.
	const instructions = "Add minutes. Mention @5 to nobody."
	plan, err := m.PlanAgentTurn(s.ID, "owner", instructions, " ", s.Version)
	if err != nil {
		t.Fatal(err)
	}
	tools := newTurnTools(plan.source, plan.scope)
	for name, messages := range map[string][]Message{
		"section": plan.messages(0),
		"route":   plan.routeMessages(tools),
		"whole":   plan.wholeMessages(tools),
		"combine": plan.combineMessages(nil, tools, false),
		"merge":   plan.combineMessages(nil, tools, true),
	} {
		var input providerContext
		if err := json.Unmarshal([]byte(messages[len(messages)-1].Content), &input); err != nil {
			t.Fatal(err)
		}
		if input.Instructions != instructions || input.Request != emptyAgentPrompt {
			t.Errorf("%s: instructions %q, request %q", name, input.Instructions, input.Request)
		}
		if !strings.Contains(messages[0].Content, AgentPrompt) {
			t.Errorf("%s: system prompt does not explain the instructions", name)
		}
	}
	reply := func(context.Context, Configuration, []Message, string, string, string) (Reply, error) {
		return Reply{Answer: "Done."}, nil
	}
	if _, err := m.StartJob(s.ID, "owner", plan.ID, plan.Version, reply); err != nil {
		t.Fatal(err)
	}
	job := waitJob(t, m, s.ID)
	if job.Status != "completed" {
		t.Fatal(job.Error)
	}
	next, err := m.PlanTurn(s.ID, "owner", "why?", job.Version)
	if err != nil {
		t.Fatal(err)
	}
	messages := next.messages(0)
	if !strings.Contains(messages[1].Content, instructions) {
		t.Errorf("history lost the instructions: %q", messages[1].Content)
	}
	if strings.Contains(messages[0].Content, AgentPrompt) || strings.Contains(messages[len(messages)-1].Content, "instructions") {
		t.Error("a message without an agent still carries instructions")
	}
}
