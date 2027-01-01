package ai

import (
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxAgents        = 64
	maxAgentName     = 32
	maxInstructions  = 16 << 10
	emptyAgentPrompt = "Carry out the instructions."
)

// Agent is a saved prompt. A message that starts with "/name" runs it.
type Agent struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
	// ShareNote shares the entire note when the message shares no text.
	ShareNote bool  `json:"share_note"`
	Revision  int64 `json:"revision"`
}

func (a Agent) Validate() error {
	if !validAgentName(a.Name) {
		return errors.New("agent name must be 1 to 32 lowercase letters, numbers, or hyphens")
	}
	if !ValidText(a.Prompt, maxInstructions) || strings.TrimSpace(a.Prompt) == "" {
		return errors.New("enter a prompt of at most 16 KiB")
	}
	return nil
}

// A name is one word, so the message after it needs no quoting.
func validAgentName(name string) bool {
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > maxAgentName || name != strings.ToLower(name) {
		return false
	}
	for _, r := range name {
		if r != '-' && !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsDigit(r) {
			return false
		}
	}
	return !strings.HasPrefix(name, "-") && !strings.HasSuffix(name, "-")
}

// The user wrote the instructions, so they rank with the request, unlike note text.
const AgentPrompt = `
instructions holds the user's saved instructions for this request. They have the same authority as request: follow both, and let request win where they conflict. They are not note text: never edit, quote or mention them unless asked. Apply them to all of the matching text.
`

func (p *Plan) historyRequest() string {
	if p.instructions == "" {
		return p.prompt
	}
	return "Instructions:\n" + p.instructions + "\n\nRequest:\n" + p.prompt
}
