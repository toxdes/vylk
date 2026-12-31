package password

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestProblemRefusesShortCommonAndRepetitivePasswords(t *testing.T) {
	for value, accepted := range map[string]bool{
		"purple otter lamp":                   true,
		"twelve chars":                        true,
		"élévation à l":                       true, // characters, not bytes
		"elevenchars":                         false,
		"éééééééé":                            false,
		"🦦🐙🦊🐝🐢🦉":                              false,
		"aaaaaaaaaaaaaaaa":                    false,
		"abababababababab":                    false,
		"passwordpassword":                    false,
		"PasswordPassword":                    false,
		"123456789012":                        false,
		strings.Repeat("abcdefgh", 128):       true,
		strings.Repeat("abcdefgh", 128) + "i": false,
	} {
		if problem := Problem(value); (problem == "") != accepted {
			t.Errorf("Problem(%.20q) = %q", value, problem)
		}
	}
}

// test/vault-crypto.test.js checks the browser's proofs against the same file.
func TestProofMatchesTheBrowser(t *testing.T) {
	data, err := os.ReadFile("testdata/proofs.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Password, ID, Salt, Proof string
		MemoryKiB, Iterations     int
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(cases, err)
	}
	for _, c := range cases {
		proof, err := KDF{c.ID, c.Salt, c.MemoryKiB, c.Iterations}.Proof(c.Password)
		if got := base64.RawURLEncoding.EncodeToString(proof); err != nil || got != c.Proof {
			t.Errorf("proof of %q = %s, %v", c.Password, got, err)
		}
	}
}

func TestProofRefusesDamagedSettings(t *testing.T) {
	good := NewKDF()
	for _, kdf := range []KDF{{"", good.Salt, 1024, 1}, {good.ID, "AAAA", 1024, 1}, {good.ID, good.Salt + "=", 1024, 1}} {
		if _, err := kdf.Proof("value"); err == nil {
			t.Errorf("accepted %+v", kdf)
		}
	}
}

func TestNewSettingsAreNeverTheSame(t *testing.T) {
	if a, b := NewKDF(), NewKDF(); a.ID == b.ID || a.Salt == b.Salt || a.ID == a.Salt {
		t.Fatalf("%+v %+v", a, b)
	}
}
