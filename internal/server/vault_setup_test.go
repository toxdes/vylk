package server

import (
	"net/http"
	"testing"

	"vylk/internal/store"
)

func TestSetupPasswordVerificationDoesNotStartMigration(t *testing.T) {
	db := testDatabase(t)
	a := &app{db: db, password: "existing-password", rl: testLimiter(t, db)}
	verify := func(proof string) int {
		t.Helper()
		response := vaultTestRequest(t, http.MethodPost, "/api/vault/setup/verify-password",
			map[string]string{"proof": proof}, a.handleVaultSetupPassword)
		if config, err := store.GetVaultConfig(db); err != nil || config != nil {
			t.Fatalf("verification created vault state: %+v %v", config, err)
		}
		if len(response.Result().Cookies()) != 0 {
			t.Fatal("verification changed the browser session")
		}
		return response.Code
	}
	if status := verify(testProof(1)); status != http.StatusConflict {
		t.Fatalf("setup with VYLK_PASSWORD still in use = %d", status)
	}
	_, proof := choosePassword(t, db)
	if status := verify(testProof(9)); status != http.StatusForbidden {
		t.Fatalf("wrong password = %d", status)
	}
	if status := verify(proof); status != http.StatusOK {
		t.Fatalf("right password = %d", status)
	}
}
