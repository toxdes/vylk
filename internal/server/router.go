package server

import (
	"io"
	"net/http"
	"strings"
	"time"

	"vylk/acknowledgements"
	"vylk/internal/asset"
	"vylk/internal/linkpreview"
	notepkg "vylk/internal/note"
	"vylk/internal/web"
)

func newHandler(a *app, assets *web.Assets, artificialDelay time.Duration) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/login", a.handleLogin)
	mux.HandleFunc("GET /api/vault/bootstrap", a.handleVaultBootstrap)
	mux.HandleFunc("POST /api/password", a.auth(a.vaultChange(a.handlePasswordChange)))
	mux.HandleFunc("GET /api/password/common", handleCommonPasswords)
	mux.HandleFunc("POST /api/vault/keys", a.auth(a.handleVaultKeys))
	mux.HandleFunc("POST /api/vault/clear-browser", emptyPost(a.handleClearBrowser))
	mux.HandleFunc("POST /api/vault/credentials", a.auth(a.vaultChange(a.handleVaultCredentialChange)))
	mux.HandleFunc("POST /api/vault/setup/verify-password", a.auth(a.vaultChange(a.handleVaultSetupPassword)))
	mux.HandleFunc("POST /api/vault/migration/start", a.auth(a.vaultChange(a.handleVaultMigrationStart)))
	mux.HandleFunc("GET /api/vault/migration/status", a.auth(a.handleVaultMigrationStatus))
	mux.HandleFunc("GET /api/vault/migration/next", a.auth(a.handleVaultMigrationNext))
	mux.HandleFunc("POST /api/vault/migration/stage", a.auth(a.vaultChange(a.handleVaultMigrationStage)))
	mux.HandleFunc("GET /api/vault/migration/staged/{id}", a.auth(a.handleVaultMigrationStagedNote))
	mux.HandleFunc("POST /api/vault/migration/verify", a.auth(a.vaultChange(a.handleVaultMigrationVerify)))
	mux.HandleFunc("POST /api/vault/migration/commit", emptyPost(a.auth(a.vaultChange(a.handleVaultMigrationCommit))))
	mux.HandleFunc("GET /api/vault/migration/assets/next", a.auth(a.handleVaultMigrationAssetsNext))
	mux.HandleFunc("POST /api/vault/migration/assets", a.auth(a.vaultChange(a.handleVaultMigrationAssetsStage)))
	mux.HandleFunc("GET /manifest.json", assets.Manifest)
	mux.HandleFunc("GET /licenses", handleLicenses)
	mux.HandleFunc("POST /api/logout", emptyPost(a.handleLogout))
	mux.HandleFunc("GET /api/check", a.auth(a.handleCheck))
	mux.HandleFunc("GET /api/devices", a.auth(a.handleDevices))
	mux.HandleFunc("DELETE /api/devices/{id}", a.auth(a.vaultChange(a.handleSignOutDevice)))
	// compressJSON marks routes whose responses shrink by more than 40% (see compression.go).
	mux.HandleFunc("GET /api/notes", compressJSON(a.vaultRoute(a.handleListNotes, a.handleVaultListNotes, false)))
	mux.HandleFunc("GET /api/sync", compressJSON(a.vaultRoute(a.handleSyncChanges, a.handleSyncChanges, false)))
	mux.HandleFunc("GET /api/sync/notes", compressJSON(a.vaultRoute(a.handleBulkGetNotes, a.handleVaultBulkGetNotes, false)))
	mux.HandleFunc("POST /api/sync/push", a.vaultRoute(a.handleSyncPush, a.handleVaultSyncPush, true))
	mux.HandleFunc("GET /api/events", a.auth(a.handleEvents))
	mux.HandleFunc("GET /api/notes/{id}", compressJSON(a.vaultRoute(a.handleGetNote, a.handleVaultGetNote, false)))
	mux.HandleFunc("POST /api/notes", a.vaultRoute(a.handleSaveNote, a.handleVaultSaveNote, true))
	mux.HandleFunc("DELETE /api/notes/{id}", a.vaultRoute(a.handleDeleteNote, a.handleVaultDeleteNote, true))
	mux.HandleFunc("GET /api/device-state", a.auth(a.handleGetDeviceState))
	mux.HandleFunc("PUT /api/device-state", a.auth(a.handlePutDeviceState))
	mux.HandleFunc("GET /api/tag-settings", a.vaultRoute(a.handleListTagSettings, a.handleListTagSettings, false))
	mux.HandleFunc("PUT /api/tag-settings/{id}", a.vaultRoute(a.handlePutPlainTagSetting, a.handlePutVaultTagSetting, true))
	mux.HandleFunc("DELETE /api/tag-settings/{id}", a.vaultRoute(a.handleDeleteTagSetting, a.handleDeleteTagSetting, true))
	// Asset bytes are opaque in both modes, so one handler serves each contract.
	mux.HandleFunc("GET /api/assets", compressJSON(a.vaultRoute(a.handleListAssets, a.handleListAssets, false)))
	mux.HandleFunc("GET /api/assets/room", a.vaultRoute(a.handleAssetRoom, a.handleAssetRoom, false))
	mux.HandleFunc("GET /api/assets/bucket", a.vaultRoute(a.handleBucketCheck, a.handleBucketCheck, false))
	mux.HandleFunc("GET /api/assets/{id}/meta", a.vaultRoute(a.handleAssetMeta, a.handleAssetMeta, false))
	mux.HandleFunc("HEAD /api/assets/{id}/upload", a.vaultRoute(a.handleAssetUploadOffset, a.handleAssetUploadOffset, false))
	mux.HandleFunc("PATCH /api/assets/{id}/upload", a.vaultRoute(a.handleAssetUpload, a.handleAssetUpload, true))
	mux.HandleFunc("POST /api/assets/{id}/parts", emptyPost(a.vaultRoute(a.handleAssetParts, a.handleAssetParts, true)))
	mux.HandleFunc("POST /api/assets/{id}/parts/sign", a.vaultRoute(a.handleSignAssetPart, a.handleSignAssetPart, true))
	mux.HandleFunc("GET /api/assets/{id}", a.vaultRoute(a.handleAssetDownload, a.handleAssetDownload, false))
	mux.HandleFunc("DELETE /api/assets/{id}", a.vaultRoute(a.handleDeleteAsset, a.handleDeleteAsset, true))
	mux.HandleFunc("POST /api/assets/{id}/restore", emptyPost(a.vaultRoute(a.handleRestoreAsset, a.handleRestoreAsset, true)))
	mux.HandleFunc("POST /api/assets/{id}/copy", emptyPost(a.vaultRoute(a.handleStartAssetCopy, a.handleStartAssetCopy, true)))
	mux.HandleFunc("DELETE /api/assets/{id}/copy", a.vaultRoute(a.handleDeleteAssetCopy, a.handleDeleteAssetCopy, true))
	mux.HandleFunc("POST /api/assets/{id}/copy/commit", a.vaultRoute(a.handleCommitAssetCopy, a.handleCommitAssetCopy, true))
	mux.HandleFunc("DELETE /api/assets/archived", a.vaultRoute(a.handleDeleteArchivedAssets, a.handleDeleteArchivedAssets, true))
	mux.HandleFunc("GET /api/assets/{id}/thumb", a.vaultRoute(a.handleAssetThumbDownload, a.handleAssetThumbDownload, false))
	mux.HandleFunc("PUT /api/assets/{id}/thumb", a.vaultRoute(a.handleAssetThumbUpload, a.handleAssetThumbUpload, true))
	mux.HandleFunc("GET /api/prefs", compressJSON(a.auth(a.handleGetPrefs)))
	mux.HandleFunc("PATCH /api/prefs", compressJSON(a.auth(a.handleSavePrefs)))
	mux.HandleFunc("POST /api/link-preview", a.auth(a.handleLinkPreview(linkpreview.New())))
	mux.HandleFunc("GET /api/ai/capabilities", a.aiEnabled(a.handleAICapabilities))
	mux.HandleFunc("GET /api/ai/configurations", a.aiEnabled(a.handleAIConfigurations))
	mux.HandleFunc("POST /api/ai/configurations", a.aiEnabled(a.handleAIConfigurations))
	mux.HandleFunc("POST /api/ai/configurations/test", a.aiEnabled(a.handleAIConfigurationTest))
	mux.HandleFunc("PUT /api/ai/configurations/{id}", a.aiEnabled(a.handleAIConfigurations))
	mux.HandleFunc("DELETE /api/ai/configurations/{id}", a.aiEnabled(a.handleAIConfigurationAction))
	mux.HandleFunc("POST /api/ai/configurations/{id}/{action}", emptyPost(a.aiEnabled(a.handleAIConfigurationAction)))
	mux.HandleFunc("GET /api/ai/agents", a.aiEnabled(a.handleAIAgents))
	mux.HandleFunc("POST /api/ai/agents", a.aiEnabled(a.handleAIAgentSave))
	mux.HandleFunc("PUT /api/ai/agents/{id}", a.aiEnabled(a.handleAIAgentSave))
	mux.HandleFunc("DELETE /api/ai/agents/{id}", a.aiEnabled(a.handleAIAgentDelete))
	mux.HandleFunc("POST /api/ai/sessions", a.aiEnabled(a.handleAISessionCreate))
	mux.HandleFunc("DELETE /api/ai/sessions/{id}", a.aiEnabled(a.handleAISession))
	mux.HandleFunc("GET /api/ai/sessions/{id}", compressJSON(a.aiEnabled(a.handleAISession)))
	mux.HandleFunc("POST /api/ai/sessions/{id}/{action}", compressJSON(a.aiEnabled(a.handleAISession)))
	shell := assets.Handler(func(path string) bool {
		return isPreferencesPath(path) || notepkg.ValidID(strings.TrimPrefix(path, "/")) || isAssetPath(path)
	})
	mux.HandleFunc("GET /assets/{id}", a.handleAssetPage(shell))
	mux.Handle("GET /", shell)
	return securityHeaders(a.assets.origins(), validateInput(artificialRTTDelayMiddleware(artificialDelay, mux)))
}

func isAssetPath(path string) bool {
	id, ok := strings.CutPrefix(path, "/assets/")
	return ok && asset.ValidID(id)
}

func isPreferencesPath(path string) bool {
	if path == "/preferences" {
		return true
	}
	if !strings.HasPrefix(path, "/preferences/") {
		return false
	}

	sectionPath := strings.TrimPrefix(path, "/preferences/")
	switch sectionPath {
	case "appearance", "home", "editor", "zen", "shortcuts", "ai", "files", "account", "encryption", "about":
		return true
	case "encryption/setup", "encryption/passphrase", "encryption/recovery":
		return true
	default:
		return false
	}
}

// handleLicenses shows the licenses of the code Vylk ships. Anyone may read them: the same
// list is public in the source repository.
func handleLicenses(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, acknowledgements.Text())
}
