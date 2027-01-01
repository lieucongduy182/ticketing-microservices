package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	inventoryv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/inventory/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/config"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/grpcx"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/logx"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/telemetry"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/infrastructure/catalog"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/infrastructure/postgres"
	grpcserver "github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/interface/grpc"
)

type settings struct {
	DatabaseURL     string        `env:"DATABASE_URL,required"`
	CatalogGRPCURL  string        `env:"CATALOG_GRPC_URL,required"`
	GRPCPort        string        `env:"GRPC_PORT" envDefault:"50053"`
	HTTPPort        string        `env:"HTTP_PORT" envDefault:"4003"`
	HoldSeatCap     int           `env:"HOLD_SEAT_CAP" envDefault:"6"`
	HoldTTL         time.Duration `env:"HOLD_TTL" envDefault:"10m"`
	SweepInterval   time.Duration `env:"SWEEP_INTERVAL" envDefault:"5s"`
	SweepBatch      int           `env:"SWEEP_BATCH" envDefault:"100"`
	OtelServiceName string        `env:"OTEL_SERVICE_NAME" envDefault:"seat-inventory"`
}

type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

type uuidV7IDs struct{}

func (uuidV7IDs) NewID() string { return uuid.Must(uuid.NewV7()).String() }

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	log := logx.New("seat-inventory")
	if err := run(); err != nil {
		log.Error("seat-inventory stopped", "error", err)
		os.Exit(1)
	}
}

// healthcheck is the compose healthcheck for the distroless image, which has no curl.
func healthcheck() int {
	port := os.Getenv("HTTP_PORT")
	if port == "" {
		port = "4003"
	}
	client := http.Client{Timeout: 3 * time.Second}
	res, err := client.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return 1
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func run() error {
	cfg, err := config.Load[settings]()
	if err != nil {
		return fmt.Errorf("config: %w", err)
	}
	log := logx.New(cfg.OtelServiceName)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	shutdownTelemetry, err := telemetry.Setup(ctx, cfg.OtelServiceName)
	if err != nil {
		return fmt.Errorf("telemetry: %w", err)
	}
	defer func() {
		flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = shutdownTelemetry(flushCtx)
	}()

	if err := pg.Migrate(ctx, cfg.DatabaseURL, postgres.Migrations); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	pool, err := pg.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("database: %w", err)
	}
	defer pool.Close()

	catalogConn, err := grpc.NewClient(cfg.CatalogGRPCURL,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithStatsHandler(otelgrpc.NewClientHandler()))
	if err != nil {
		return fmt.Errorf("catalog client: %w", err)
	}
	defer func() { _ = catalogConn.Close() }()

	clock := systemClock{}
	svc := application.NewService(postgres.New(pool), catalog.NewLayoutSource(catalogConn), clock, uuidV7IDs{},
		domain.Policy{Cap: cfg.HoldSeatCap, TTL: cfg.HoldTTL})

	sweepDone := make(chan struct{})
	go func() {
		defer close(sweepDone)
		svc.RunSweeper(ctx, cfg.SweepInterval, cfg.SweepBatch, log)
	}()

	srv := grpcx.NewServer(log)
	inventoryv1.RegisterInventoryServiceServer(srv, grpcserver.New(svc, clock))
	serveErr := grpcx.Serve(ctx, srv, ":"+cfg.GRPCPort, ":"+cfg.HTTPPort, log)
	stop()
	<-sweepDone
	return serveErr
}
