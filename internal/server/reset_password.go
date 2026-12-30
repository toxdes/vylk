package server

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/term"

	"vylk/internal/auth"
	"vylk/internal/password"
	"vylk/internal/store"
)

// resetPassword is `vylk reset-password`, for whoever has access to the server. It opens
// nothing they cannot read already: once encryption has started, only the password or the
// recovery key opens the notes, so it refuses.
func resetPassword(databasePath string, in io.Reader, out io.Writer, readHidden func() (string, error)) error {
	path, err := filepath.Abs(databasePath)
	if err != nil {
		return err
	}
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("no Vylk database at %s; set VYLK_DB to its path, as your server does, and run this again", path)
	}
	db, err := store.OpenDB(path)
	if err != nil {
		return fmt.Errorf("open %s: %w", path, err)
	}
	defer db.Close()
	pending, err := store.PendingMigrations(db)
	if err != nil {
		return fmt.Errorf("%s is not a Vylk database: %w", path, err)
	}
	if len(pending) > 0 {
		return fmt.Errorf("%s is from an older version; start this version of Vylk once, then run this again", path)
	}
	vault, err := store.GetVaultConfig(db)
	if err != nil {
		return err
	}
	if err := refuseEncrypted(vault); err != nil {
		return err
	}
	var notes int
	if err := db.QueryRow("SELECT COUNT(*) FROM notes").Scan(&notes); err != nil {
		return err
	}
	fmt.Fprintf(out, `Database: %s
Notes: %d

This sets a new password and signs out every device. VYLK_PASSWORD will not work again.
Continue? [y/N] `, path, notes)
	answer, err := bufio.NewReader(in).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	if answer = strings.ToLower(strings.TrimSpace(answer)); answer != "y" && answer != "yes" {
		return errors.New("nothing was changed")
	}
	fmt.Fprint(out, "New password: ")
	value, err := readHidden()
	if err != nil {
		return err
	}
	if problem := password.Problem(value); problem != "" {
		return errors.New(problem)
	}
	fmt.Fprint(out, "\nRepeat new password: ")
	repeated, err := readHidden()
	if err != nil {
		return err
	}
	fmt.Fprintln(out)
	if repeated != value {
		return errors.New("the passwords do not match; nothing was changed")
	}
	kdf := password.NewKDF()
	proof, err := kdf.Proof(value)
	if err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The write comes first, so that a running server cannot start encryption in between.
	if err := store.SetChosenPasswordTx(tx, store.ChosenPassword{KDF: kdf, Hash: password.Hash(proof)}); err != nil {
		return err
	}
	if vault, err = store.GetVaultConfig(tx); err != nil {
		return err
	}
	if err := refuseEncrypted(vault); err != nil {
		return err
	}
	if err := auth.NewSessionStore(db).RevokeAllTx(tx, "credentials_changed"); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	fmt.Fprintln(out, "Password changed. This server handled it, so before you turn on encryption, change it once more in Vylk.")
	return nil
}

func refuseEncrypted(vault *store.VaultConfig) error {
	switch {
	case vault == nil:
		return nil
	case vault.Mode == store.VaultPreparing:
		return errors.New("encryption setup has started, so the password cannot be reset here; finish the setup in Vylk")
	default:
		return errors.New("these notes are encrypted, so the password cannot be reset here; sign in with your recovery key, then change the password")
	}
}

// readTerminalPassword reads a line without showing it. Only a person at a terminal can answer,
// so the password never ends up in a script or the shell's history.
func readTerminalPassword() (string, error) {
	value, err := term.ReadPassword(int(os.Stdin.Fd()))
	return string(value), err
}
