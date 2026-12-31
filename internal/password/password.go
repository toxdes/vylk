// Package password holds the rule for passwords people choose, and turns one into the proof
// that signs in. The browser does both too, so a chosen password never reaches the server; this
// copy is for VYLK_PASSWORD and for `vylk reset-password`.
package password

import (
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
	"unicode/utf8"

	_ "embed"

	"golang.org/x/crypto/argon2"
)

const (
	MinLength = 12
	// In bytes, so that the browser's limit, in UTF-16 units, also accepts it.
	maxLength = 1024
	// Fewer different characters than this, such as "aaaaaaaaaaaa", are quickly tried.
	minDistinct = 5
)

// Common names passwords of MinLength or more characters that attackers try first: the first 8
// hex digits of the SHA-256 of each, in lower case, from SecLists (see acknowledgements).
//
//go:embed common.txt
var Common string

// Problem says why a new password is refused, or is empty.
func Problem(value string) string {
	switch {
	case utf8.RuneCountInString(value) < MinLength:
		return "use at least 12 characters"
	case len(value) > maxLength:
		return "use at most 1024 characters"
	}
	distinct := map[rune]bool{}
	for _, r := range value {
		distinct[r] = true
	}
	sum := sha256.Sum256([]byte(strings.ToLower(value)))
	if len(distinct) < minDistinct || strings.Contains(Common, hex.EncodeToString(sum[:4])+"\n") {
		return "this password is easy to guess"
	}
	return ""
}

// KDF is how a password was turned into its proof. ID and Salt are 16 bytes in base64url. ID
// also names the vault, once the notes are encrypted.
type KDF struct {
	ID         string
	Salt       string
	MemoryKiB  int
	Iterations int
}

// The cost of a new password, as in vault-crypto.js.
const (
	MemoryKiB  = 64 * 1024
	Iterations = 3
)

func NewKDF() KDF {
	return KDF{ID: randomID(), Salt: randomID(), MemoryKiB: MemoryKiB, Iterations: Iterations}
}

func randomID() string {
	bytes := make([]byte, 16)
	rand.Read(bytes)
	return base64.RawURLEncoding.EncodeToString(bytes)
}

// Hash is what the server stores of a proof, so that its database does not sign anyone in.
func Hash(proof []byte) []byte {
	sum := sha256.Sum256(proof)
	return sum[:]
}

// Proof is what the browser sends to sign in.
func (k KDF) Proof(value string) ([]byte, error) {
	id, idErr := base64.RawURLEncoding.Strict().DecodeString(k.ID)
	salt, saltErr := base64.RawURLEncoding.Strict().DecodeString(k.Salt)
	if idErr != nil || saltErr != nil || len(id) != 16 || len(salt) != 16 {
		return nil, errors.New("invalid password settings")
	}
	key := argon2.IDKey([]byte(value), salt, uint32(k.Iterations), uint32(k.MemoryKiB), 1, 32)
	return hkdf.Key(sha256.New, key, id, "vylk/v1/login", 32)
}
