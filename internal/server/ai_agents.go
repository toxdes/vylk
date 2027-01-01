package server

import (
	"errors"
	"net/http"

	"vylk/internal/ai"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

func (a *app) handleAIAgents(w http.ResponseWriter, _ *http.Request) {
	agents, err := store.AIAgents(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "ai_storage_failed", "could not load agents")
		return
	}
	httpx.WriteJSON(w, agents)
}

func (a *app) handleAIAgentSave(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name      string `json:"name"`
		Prompt    string `json:"prompt"`
		ShareNote bool   `json:"share_note"`
		Revision  int64  `json:"revision"`
	}
	// JSON can escape each prompt byte as six.
	if !httpx.DecodeJSON(w, r, &input, 100<<10) {
		return
	}
	agent := ai.Agent{ID: r.PathValue("id"), Name: input.Name, Prompt: input.Prompt, ShareNote: input.ShareNote, Revision: input.Revision}
	create := r.Method == http.MethodPost
	if create {
		agent.ID = ai.ID()
	} else if !validHexID(agent.ID) {
		aiError(w, errors.New("invalid agent ID"))
		return
	}
	if !validAIRevision(agent.Revision, create) {
		httpx.WriteAPIError(w, 400, "invalid_ai_agent", "invalid agent revision")
		return
	}
	if err := agent.Validate(); err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_ai_agent", err.Error())
		return
	}
	saved, err := store.SaveAIAgent(a.db, agent, create)
	switch {
	case errors.Is(err, store.ErrAIAgentName):
		httpx.WriteAPIError(w, http.StatusConflict, "ai_agent_name_taken", err.Error())
	case errors.Is(err, store.ErrAIAgentLimit):
		httpx.WriteAPIError(w, http.StatusBadRequest, "ai_agent_limit", err.Error())
	case errors.Is(err, store.ErrRevisionConflict):
		httpx.WriteAPIError(w, http.StatusConflict, "ai_agent_changed", "this agent changed on another device; open it again")
	case err != nil:
		httpx.WriteAPIError(w, http.StatusInternalServerError, "ai_storage_failed", "could not save the agent")
	default:
		a.publishChange("ai")
		httpx.WriteJSON(w, saved)
	}
}

func (a *app) handleAIAgentDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validHexID(id) {
		aiError(w, errors.New("invalid agent ID"))
		return
	}
	if err := store.DeleteAIAgent(a.db, id); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "ai_storage_failed", "could not delete the agent")
		return
	}
	a.publishChange("ai")
	w.WriteHeader(http.StatusNoContent)
}
