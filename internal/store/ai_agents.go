package store

import (
	"database/sql"
	"errors"

	"vylk/internal/ai"
)

var (
	ErrAIAgentName  = errors.New("another agent has this name")
	ErrAIAgentLimit = errors.New("at most 64 agents are supported")
)

func migrateAIAgents(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE ai_agents (
		id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL,
		share_note INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1)`)
	return err
}

const aiAgentColumns = `SELECT id,name,prompt,share_note,revision FROM ai_agents`

func scanAIAgent(row interface{ Scan(...any) error }) (agent ai.Agent, err error) {
	err = row.Scan(&agent.ID, &agent.Name, &agent.Prompt, &agent.ShareNote, &agent.Revision)
	return agent, err
}

func AIAgents(db *sql.DB) ([]ai.Agent, error) {
	rows, err := db.Query(aiAgentColumns + ` ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	agents := []ai.Agent{}
	for rows.Next() {
		agent, err := scanAIAgent(rows)
		if err != nil {
			return nil, err
		}
		agents = append(agents, agent)
	}
	return agents, rows.Err()
}

func AIAgent(db *sql.DB, id string) (ai.Agent, error) {
	return scanAIAgent(db.QueryRow(aiAgentColumns+` WHERE id=?`, id))
}

// SaveAIAgent returns the agent as saved, with its new revision.
func SaveAIAgent(db *sql.DB, agent ai.Agent, create bool) (ai.Agent, error) {
	tx, err := db.Begin()
	if err != nil {
		return ai.Agent{}, err
	}
	defer tx.Rollback()
	var count int
	var taken bool
	if err := tx.QueryRow(`SELECT COUNT(*),COALESCE(MAX(name=? AND id<>?),0) FROM ai_agents`, agent.Name, agent.ID).Scan(&count, &taken); err != nil {
		return ai.Agent{}, err
	}
	if taken {
		return ai.Agent{}, ErrAIAgentName
	}
	if create {
		if count >= ai.MaxAgents {
			return ai.Agent{}, ErrAIAgentLimit
		}
		agent.Revision = 1
		if _, err := tx.Exec(`INSERT INTO ai_agents(id,name,prompt,share_note,revision) VALUES(?,?,?,?,?)`, agent.ID, agent.Name, agent.Prompt, agent.ShareNote, agent.Revision); err != nil {
			return ai.Agent{}, err
		}
		return agent, tx.Commit()
	}
	result, err := tx.Exec(`UPDATE ai_agents SET name=?,prompt=?,share_note=?,revision=revision+1 WHERE id=? AND revision=?`, agent.Name, agent.Prompt, agent.ShareNote, agent.ID, agent.Revision)
	if err != nil {
		return ai.Agent{}, err
	}
	if n, err := result.RowsAffected(); err != nil {
		return ai.Agent{}, err
	} else if n != 1 {
		return ai.Agent{}, ErrRevisionConflict
	}
	agent.Revision++
	return agent, tx.Commit()
}

func DeleteAIAgent(db *sql.DB, id string) error {
	_, err := db.Exec(`DELETE FROM ai_agents WHERE id=?`, id)
	return err
}
