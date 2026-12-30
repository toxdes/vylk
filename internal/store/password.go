package store

import (
	"database/sql"
	"errors"
	"fmt"

	"vylk/internal/password"
)

// ChosenPassword is a password someone chose in place of VYLK_PASSWORD. While encryption is off
// it has a table of its own; afterwards the vault's configuration holds it.
type ChosenPassword struct {
	password.KDF
	Hash []byte
}

// SignIn is what opens the server now. Chosen is nil while that is VYLK_PASSWORD.
type SignIn struct {
	Vault  *VaultConfig
	Chosen *ChosenPassword
}

func GetSignIn(db *sql.DB) (SignIn, error) {
	vault, err := GetVaultConfig(db)
	if err != nil {
		return SignIn{}, err
	}
	if vault != nil && vault.Mode != VaultPreparing {
		return SignIn{vault, vault.Password()}, nil
	}
	var chosen ChosenPassword
	err = db.QueryRow(`SELECT password_id, salt, memory_kib, iterations, proof_hash
		FROM chosen_password WHERE id = 1`).Scan(
		&chosen.ID, &chosen.Salt, &chosen.MemoryKiB, &chosen.Iterations, &chosen.Hash)
	if errors.Is(err, sql.ErrNoRows) {
		return SignIn{Vault: vault}, nil
	}
	if err != nil {
		return SignIn{}, fmt.Errorf("read password: %w", err)
	}
	return SignIn{vault, &chosen}, nil
}

// Password is the password that unlocks the vault.
func (c *VaultConfig) Password() *ChosenPassword {
	return &ChosenPassword{password.KDF{
		ID: c.VaultID, Salt: c.KDFSalt, MemoryKiB: c.KDFMemoryKiB, Iterations: c.KDFIterations,
	}, c.AuthHash}
}

func SetChosenPasswordTx(tx *sql.Tx, chosen ChosenPassword) error {
	_, err := tx.Exec(`INSERT OR REPLACE INTO chosen_password
		(id, password_id, salt, memory_kib, iterations, proof_hash) VALUES (1, ?, ?, ?, ?, ?)`,
		chosen.ID, chosen.Salt, chosen.MemoryKiB, chosen.Iterations, chosen.Hash)
	return err
}
