package server

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"vylk/internal/asset"
	"vylk/internal/password"
	"vylk/internal/store"
	"vylk/internal/web"
)

const defaultDatabasePath = "./vylk.db"

type runtimeConfig struct {
	AppName                string
	Password               string
	Port                   string
	NotesDir               string
	DatabasePath           string
	TrustProxy             bool
	DisableVaultChanges    bool
	RequireStrongPasswords bool
	OpenBrowser            bool
	ArtificialDelay        time.Duration
	AIConcurrency          int
	// AssetDir defaults to a folder inside NotesDir once that path is absolute.
	AssetDir     string
	AssetMaxSize int64
	// AssetS3 keeps files in a bucket instead of AssetDir; staging stays in AssetDir.
	AssetS3 *asset.S3Config
}

// validateRuntimeCredentials refuses settings that would leave nobody able to sign in, and a weak
// VYLK_PASSWORD when VYLK_REQUIRE_STRONG_PASSWORDS asks for a strong one.
func validateRuntimeCredentials(config runtimeConfig, current store.SignIn) error {
	if config.DisableVaultChanges && current.Vault != nil && current.Vault.Mode == store.VaultPreparing {
		return errors.New("VYLK_DISABLE_VAULT_CHANGES cannot be enabled while a vault migration is in progress")
	}
	if current.Chosen != nil {
		return nil
	}
	if config.Password == "" {
		return errors.New("VYLK_PASSWORD environment variable is required until you choose your own password")
	}
	if problem := password.Problem(config.Password); config.RequireStrongPasswords && problem != "" {
		return errors.New("VYLK_PASSWORD is too weak: " + problem)
	}
	return nil
}

func loadRuntimeConfig(args []string, getenv func(string) string, secret func(string) (string, error)) (runtimeConfig, error) {
	// Never silently write plaintext under an obsolete encryption configuration.
	for _, name := range []string{"VYLK_ENCRYPTION_PASSWORD", "VYLK_ENCRYPTION_KEY", "VYLK_ENCRYPTION_PASSWORD_FILE", "VYLK_ENCRYPTION_KEY_FILE", "VYLK_MIGRATE_ENCRYPTION"} {
		if getenv(name) != "" {
			return runtimeConfig{}, fmt.Errorf("%s is no longer supported: server-side encryption was removed; export existing server-encrypted notes with the previous version before upgrading", name)
		}
	}
	appName, err := web.ConfiguredName(getenv(web.NameEnv))
	if err != nil {
		return runtimeConfig{}, fmt.Errorf("app name: %w", err)
	}
	startingPassword, err := secret("VYLK_PASSWORD")
	if err != nil {
		return runtimeConfig{}, fmt.Errorf("password: %w", err)
	}
	requireStrongPasswords, err := strconv.ParseBool(valueOrDefault(getenv("VYLK_REQUIRE_STRONG_PASSWORDS"), "false"))
	if err != nil {
		return runtimeConfig{}, fmt.Errorf("VYLK_REQUIRE_STRONG_PASSWORDS must be true, false, 1, or 0: %w", err)
	}
	disableVaultChanges, err := strconv.ParseBool(valueOrDefault(getenv("VYLK_DISABLE_VAULT_CHANGES"), "false"))
	if err != nil {
		return runtimeConfig{}, fmt.Errorf("VYLK_DISABLE_VAULT_CHANGES must be true, false, 1, or 0: %w", err)
	}
	aiConcurrency, err := strconv.Atoi(valueOrDefault(getenv("VYLK_AI_CONCURRENCY"), "4"))
	if err != nil || aiConcurrency < 1 || aiConcurrency > 8 {
		return runtimeConfig{}, fmt.Errorf("VYLK_AI_CONCURRENCY must be an integer from 1 to 8")
	}
	assetMaxSize := int64(0) // not set: the largest object S3 stores
	if value := getenv("VYLK_ASSET_MAX_SIZE"); value != "" {
		if assetMaxSize, err = asset.ParseSize(value); err != nil {
			return runtimeConfig{}, fmt.Errorf("VYLK_ASSET_MAX_SIZE: %w", err)
		}
		if assetMaxSize > asset.MaxS3ObjectSize {
			return runtimeConfig{}, fmt.Errorf("VYLK_ASSET_MAX_SIZE must be at most 5T")
		}
	}
	var assetS3 *asset.S3Config
	switch storeKind := valueOrDefault(getenv("VYLK_ASSET_STORE"), "local"); storeKind {
	case "local":
	case "s3":
		if assetS3, err = loadS3Config(getenv, secret); err != nil {
			return runtimeConfig{}, err
		}
		if asset.MaxStoredSize(assetMaxSize) > asset.MaxS3ObjectSize {
			return runtimeConfig{}, fmt.Errorf("VYLK_ASSET_MAX_SIZE must leave files under 5 TiB with S3 storage, the largest object S3 stores")
		}
	default:
		return runtimeConfig{}, fmt.Errorf("VYLK_ASSET_STORE must be local or s3, not %q", storeKind)
	}
	return runtimeConfig{
		AIConcurrency:          aiConcurrency,
		AppName:                appName,
		Password:               startingPassword,
		Port:                   valueOrDefault(getenv("PORT"), "8080"),
		NotesDir:               valueOrDefault(getenv("VYLK_DIR"), "./notes"),
		DatabasePath:           valueOrDefault(getenv("VYLK_DB"), defaultDatabasePath),
		TrustProxy:             getenv("VYLK_TRUST_PROXY") == "1",
		DisableVaultChanges:    disableVaultChanges,
		RequireStrongPasswords: requireStrongPasswords,
		OpenBrowser:            shouldOpenBrowser(args, getenv),
		ArtificialDelay:        parseArtificialRTTDelay(getenv(artificialRTTDelayEnv)),
		AssetDir:               getenv("VYLK_ASSET_DIR"),
		AssetMaxSize:           assetMaxSize,
		AssetS3:                assetS3,
	}, nil
}

func loadS3Config(getenv func(string) string, secret func(string) (string, error)) (*asset.S3Config, error) {
	config := &asset.S3Config{
		Endpoint: getenv("VYLK_S3_ENDPOINT"),
		Bucket:   getenv("VYLK_S3_BUCKET"),
		Prefix:   getenv("VYLK_S3_PREFIX"),
		Region:   valueOrDefault(getenv("AWS_REGION"), getenv("AWS_DEFAULT_REGION")),
	}
	config.AccessKeyID = getenv("AWS_ACCESS_KEY_ID")
	var err error
	if config.SecretAccessKey, err = secret("AWS_SECRET_ACCESS_KEY"); err != nil {
		return nil, fmt.Errorf("AWS_SECRET_ACCESS_KEY: %w", err)
	}
	if config.SessionToken, err = secret("AWS_SESSION_TOKEN"); err != nil {
		return nil, fmt.Errorf("AWS_SESSION_TOKEN: %w", err)
	}
	if config.PathStyle, err = strconv.ParseBool(valueOrDefault(getenv("VYLK_S3_FORCE_PATH_STYLE"), "false")); err != nil {
		return nil, fmt.Errorf("VYLK_S3_FORCE_PATH_STYLE must be true, false, 1, or 0: %w", err)
	}
	// Most S3-compatible services accept us-east-1 when they have no regions.
	if config.Region == "" && config.Endpoint != "" {
		config.Region = "us-east-1"
	}
	switch {
	case config.Bucket == "":
		return nil, fmt.Errorf("VYLK_S3_BUCKET is required with VYLK_ASSET_STORE=s3")
	case config.Region == "":
		return nil, fmt.Errorf("AWS_REGION is required with VYLK_ASSET_STORE=s3 on AWS")
	case config.AccessKeyID == "" || config.SecretAccessKey == "":
		return nil, fmt.Errorf("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required with VYLK_ASSET_STORE=s3")
	}
	// Validates the endpoint now rather than at startup.
	if _, err := asset.NewS3Store(*config); err != nil {
		return nil, err
	}
	return config, nil
}

func valueOrDefault(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

// readSecret supports Docker/Kubernetes-style *_FILE secrets without putting a
// reusable login secret in the process environment. A final line
// break is removed because secret mounts conventionally include one.
func readSecret(name string) (string, error) {
	if path := os.Getenv(name + "_FILE"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		return strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r"), nil
	}
	return os.Getenv(name), nil
}
