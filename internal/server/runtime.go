package server

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/term"

	"vylk/acknowledgements"
	"vylk/internal/auth"
	"vylk/internal/event"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
	"vylk/internal/web"
)

var version = "dev"

var appRevision string

// infoFlag answers --version and --licenses, which read no configuration and open no files.
func infoFlag(args []string) (string, bool) {
	for _, arg := range args {
		switch arg {
		case "-v", "--version", "-version":
			return version + "\n", true
		case "--licenses", "-licenses":
			return acknowledgements.Text(), true
		}
	}
	return "", false
}

// Main runs the Vylk server process. Process-level exit handling remains in
// this package so startup and shutdown behavior can be characterized without
// coupling the implementation to the executable package.
func Main() {
	if text, ok := infoFlag(os.Args[1:]); ok {
		fmt.Print(text)
		return
	}

	if len(os.Args) > 1 && os.Args[1] == "reset-password" {
		if !term.IsTerminal(int(os.Stdin.Fd())) {
			log.Fatal("run vylk reset-password in a terminal; with Docker, use docker exec -it")
		}
		databasePath := valueOrDefault(os.Getenv("VYLK_DB"), defaultDatabasePath)
		if err := resetPassword(databasePath, os.Stdin, os.Stdout, readTerminalPassword); err != nil {
			fmt.Fprintf(os.Stderr, "\n%v\n", err)
			os.Exit(1)
		}
		return
	}

	config, err := loadRuntimeConfig(os.Args[1:], os.Getenv, readSecret)
	if err != nil {
		log.Fatal(err)
	}
	notesDir, err := filepath.Abs(config.NotesDir)
	if err != nil {
		log.Fatalf("invalid notes directory: %v", err)
	}
	if err := os.MkdirAll(notesDir, 0755); err != nil {
		log.Fatalf("cannot create notes directory: %v", err)
	}

	db, err := store.OpenDB(config.DatabasePath)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer db.Close()

	if err := store.InitDB(db, config.DatabasePath); err != nil {
		log.Fatalf("init db: %v", err)
	}
	instanceID, err := store.InstanceID(db)
	if err != nil {
		log.Fatalf("read instance identity: %v", err)
	}
	current, err := store.GetSignIn(db)
	if err != nil {
		log.Fatalf("vault config: %v", err)
	}
	vaultConfig := current.Vault
	var holdsNotes bool
	if err := db.QueryRow("SELECT EXISTS (SELECT 1 FROM notes)").Scan(&holdsNotes); err != nil {
		log.Fatalf("read notes: %v", err)
	}
	warning, err := validateRuntimeCredentials(config, current, holdsNotes)
	if err != nil {
		log.Fatal(err)
	}
	if warning != "" {
		log.Print(warning)
	}

	sessions := auth.NewSessionStore(db)

	rl, err := auth.NewRateLimiter(db, config.TrustProxy)
	if err != nil {
		log.Fatalf("rate limiter: %v", err)
	}

	if vaultConfig == nil || vaultConfig.Mode == store.VaultPreparing {
		if err := validatePlaintextStorage(notesDir); err != nil {
			log.Fatalf("notes storage: %v", err)
		}
	}

	assetDir, err := filepath.Abs(valueOrDefault(config.AssetDir, filepath.Join(notesDir, defaultAssetDir)))
	if err != nil {
		log.Fatalf("invalid asset directory: %v", err)
	}
	assetBackend, err := newAssetBackend(assetDir, config.AssetMaxSize, config.AssetS3)
	if err != nil {
		log.Fatalf("asset storage: %v", err)
	}
	assets, err := web.New(config.AppName, assetBackend.origins()...)
	if err != nil {
		log.Fatalf("web assets: %v", err)
	}
	appRevision = assets.Revision()

	app := &app{
		assets:              assetBackend,
		aiConcurrency:       config.AIConcurrency,
		db:                  db,
		instanceID:          instanceID,
		sessions:            sessions,
		password:            config.Password,
		disableVaultChanges: config.DisableVaultChanges,
		notesDir:            notesDir,
		noteCache:           notepkg.NewCache(),
		rl:                  rl,
		events:              event.NewBroker(),
		streamsClosed:       make(chan struct{}),
	}
	if err := app.recoverFileOperations(); err != nil {
		log.Fatalf("recover pending file operations: %v", err)
	}
	if err := app.removeOrphanedStageFiles(); err != nil {
		log.Fatalf("remove orphaned stage files: %v", err)
	}
	if err := app.resumeVaultCleanup(); err != nil {
		log.Printf("remove plaintext: %v", err)
		go app.retryVaultCleanup()
	}
	if err := app.recoverVaultFileOperations(); err != nil {
		log.Fatalf("recover encrypted file operations: %v", err)
	}
	if err := app.cleanupVaultArchives(time.Now().UTC()); err != nil {
		log.Printf("clean expired vault archives: %v", err)
	}
	if err := app.sweepAssets(context.Background(), time.Now()); err != nil {
		log.Printf("sweep files: %v", err)
	}

	go func() {
		if !app.usesStartingPassword(current.Chosen) && config.Password != "" && !config.DisableVaultChanges {
			log.Print("VYLK_PASSWORD is not used: this server has a password chosen in Vylk")
		}
	}()
	go sessions.CleanupLoop()
	go app.vaultArchiveCleanupLoop()
	go app.assetSweepLoop()

	if config.ArtificialDelay > 0 {
		log.Printf("artificial request delay enabled: %s per request", config.ArtificialDelay)
	}

	srv := &http.Server{
		Addr:         ":" + config.Port,
		Handler:      newHandler(app, assets, config.ArtificialDelay),
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 30 * time.Second,
		IdleTimeout:  60 * time.Second,
	}
	// Shutdown waits for open requests; end event streams so it need not wait out its timeout.
	srv.RegisterOnShutdown(func() { close(app.streamsClosed) })

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	listener, err := net.Listen("tcp", srv.Addr)
	if err != nil {
		log.Fatalf("server: %v", err)
	}
	actualPort := listener.Addr().(*net.TCPAddr).Port
	serverURL := "http://127.0.0.1:" + strconv.Itoa(actualPort) + "/"
	go func() {
		err := srv.Serve(listener)
		if err != nil && err != http.ErrServerClosed {
			log.Fatalf("server: %v", err)
		}
	}()
	log.Printf("vylk running on :%d (notes: %s, db: %s)", actualPort, notesDir, config.DatabasePath)
	if config.OpenBrowser {
		if err := openBrowser(serverURL); err != nil {
			log.Printf("could not open browser at %s: %v", serverURL, err)
		}
	}

	<-ctx.Done()
	log.Println("shutting down...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	srv.Shutdown(shutdownCtx)
}
