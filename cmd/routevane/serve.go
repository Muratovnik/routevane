package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/infrastructure/catalogyaml"
	"github.com/Muratovnik/routevane/internal/infrastructure/filesystem"
	"github.com/Muratovnik/routevane/internal/infrastructure/httpapi"
	"github.com/Muratovnik/routevane/internal/infrastructure/processlock"
	"github.com/Muratovnik/routevane/internal/infrastructure/sqlite"
	"github.com/Muratovnik/routevane/internal/sources/httpfeed"
)

const shutdownRecoveryBudget = 135 * time.Second

func runServe(stdout io.Writer, logger *slog.Logger, options serveOptions, deps runtimeDeps) int {
	started := time.Now().UTC()
	catalog, err := catalogyaml.Load(deps.Context, options.CatalogDir)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "catalog_invalid")
		return 2
	}
	resolved, err := resolveAdapters(deps.Context, deps, logger)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "adapters_unavailable")
		return 2
	}
	defer resolved.Close()
	definitions := make([]domain.ListDefinition, 0, len(catalog.Lists))
	for _, definition := range catalog.Lists {
		definitions = append(definitions, definition)
	}
	if err := resolved.validateSourceDefinitions(definitions...); err != nil {
		logger.Warn("serve failed", "operation", "serve", "error", err.Error())
		logResult(logger, "serve", "", "", "failed", 0, started, "adapters_unavailable")
		return 2
	}
	targets := catalogTargets(catalog, resolved.renderers)
	if len(targets) == 0 {
		logResult(logger, "serve", "", "", "failed", 0, started, "target_invalid")
		return 2
	}
	root, err := filesystem.EnsureDataRoot(options.DataDir)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "data_root_invalid")
		return 2
	}
	lock, err := processlock.Acquire(root)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "server_lock_unavailable")
		return 1
	}
	defer lock.Close()
	store, err := sqlite.Open(deps.Context, root)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "database_unavailable")
		return 1
	}
	defer store.Close()
	publication, err := application.NewPublicationService(application.PublicationConfig{Definitions: catalog.Lists, LocalListIDs: catalog.LocalListIDs, Categories: catalog.Categories, Targets: targets, FeedURL: httpfeed.ValidateURL, Store: store, Files: filesystem.PublishedStore{DataRoot: root}, Renderers: resolved.renderers, Sources: resolved.sources, Clock: application.ClockFunc(deps.Now)})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	// Outputs created before ADR 0054 carry the retired catalog-wide target
	// revision. They move to their own target's revision before anything can
	// build them; a database that cannot do so is not served half-upgraded.
	if _, err := application.RebaseLegacyTargetRevisions(deps.Context, store, targets, resolved.renderers); err != nil {
		logger.Warn("serve failed", "operation", "serve", "error", err.Error())
		logResult(logger, "serve", "", "", "failed", 0, started, "target_revisions_unavailable")
		return 1
	}
	// Operator-defined lists and standing list corrections are part of
	// the catalog this process serves. Serving lists without them would
	// silently publish something else than stored, so a registry that cannot
	// be read is a startup failure, not a degraded mode.
	if err := publication.LoadCustomLists(deps.Context); err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "custom_lists_unavailable")
		return 1
	}
	if err := publication.LoadListTuning(deps.Context); err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "list_tuning_unavailable")
		return 1
	}
	// Category membership is operator-owned over the catalog seed (ADR 0028),
	// and every route that names a category expands through it. Serving with an
	// unread overlay would publish the shipped grouping under the operator's
	// name, so it is a startup failure rather than a degraded mode.
	if err := publication.LoadCategories(deps.Context); err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "categories_unavailable")
		return 1
	}
	if options.DesktopToken != "" {
		options.Port, err = filesystem.DesktopPort(root)
		if err != nil {
			logResult(logger, "serve", "", "", "failed", 0, started, "desktop_port_invalid")
			return 1
		}
	}
	var listener net.Listener
	if options.DesktopToken != "" && options.Port == 0 {
		listener, err = listenNewDesktopPort(logger, deps, 0)
	} else {
		listener, err = deps.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", options.Port))
	}
	savedDesktopPort := options.Port
	replacingDesktopPort := false
	if err != nil && options.DesktopToken != "" && options.Port != 0 {
		if !options.RecoverDesktopPort {
			_, _ = fmt.Fprintln(stdout, "routevane:desktop-port-unavailable")
			logResult(logger, "serve", "", "", "failed", 0, started, "desktop_listen_failed")
			return 1
		}
		listener, err = listenNewDesktopPort(logger, deps, savedDesktopPort)
		replacingDesktopPort = err == nil
	}
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "listen_failed")
		return 1
	}
	defer listener.Close()
	tcp, ok := listener.Addr().(*net.TCPAddr)
	if !ok || tcp.IP.To4() == nil || !tcp.IP.IsLoopback() {
		logResult(logger, "serve", "", "", "failed", 0, started, "listen_failed")
		return 1
	}
	if options.DesktopToken != "" && options.Port == 0 {
		if err := filesystem.SaveDesktopPort(root, tcp.Port); err != nil {
			logResult(logger, "serve", "", "", "failed", 0, started, "desktop_port_unavailable")
			return 1
		}
	}
	// The server can apply what it publishes. Deployment is composed separately
	// because it is a different decision: publication owns formats, deployment
	// owns transports.
	deployers := deployerRegistry(deps, deployOptions{})
	deployments, err := application.NewDeploymentService(application.DeploymentConfig{
		Artifacts:     publication,
		Deployers:     deployers,
		Backups:       filesystem.BackupStore{DataRoot: root},
		ManagedRoutes: store, ManagedFQDN: store,
		Clock: application.ClockFunc(deps.Now),
	})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	deploymentAttempts, err := application.NewDeploymentAttemptService(application.DeploymentAttemptConfig{
		Deployments: deployments, Journal: store, Clock: application.ClockFunc(deps.Now),
	})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	// The registry is composed here rather than inside publication: what an
	// operator installed is a fact about their network, and the credential it
	// may hold belongs to the operating system rather than to this database.
	deployableIDs := make(map[string]struct{}, len(targets))
	credentialTargets := make(map[string]struct{}, len(targets))
	interfaceTargets := make(map[string]struct{}, len(targets))
	tokenTargets := make(map[string]bool, len(targets))
	for _, target := range deployments.DeployableTargets() {
		deployableIDs[target.TargetID] = struct{}{}
		tokenTargets[target.TargetID] = target.Requirements.SupportsToken
		if target.Requirements.NeedsCredential {
			credentialTargets[target.TargetID] = struct{}{}
		}
		if target.Requirements.NeedsInterface {
			interfaceTargets[target.TargetID] = struct{}{}
		}
	}
	devices, err := application.NewDeviceService(application.DeviceConfig{
		Store:                    store,
		Secrets:                  deps.Secrets,
		Targets:                  publication.Targets,
		Deployable:               func(id string) bool { _, ok := deployableIDs[id]; return ok },
		SupportsToken:            func(id string) bool { return tokenTargets[id] },
		NeedsCredential:          func(id string) bool { _, ok := credentialTargets[id]; return ok },
		NeedsInterface:           func(id string) bool { _, ok := interfaceTargets[id]; return ok },
		ValidateStoredConnection: deployments.ValidateStoredConnection,
		RetireManagedRoutes:      deployments.RetireManagedRoutes,
		CheckCredential:          deployments.CheckCredential,
		Clock:                    application.ClockFunc(deps.Now),
		Entropy:                  rand.Reader,
	})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	// Retiring a format can first remove what it delivered (ADR 0060). It runs
	// the same deployers, backups and ownership ledgers as a send, and records
	// each removal in its own journal.
	deviceCleanups, err := application.NewDeviceCleanupService(application.DeviceCleanupConfig{
		Publication: publication, Devices: devices, Deployers: deployers,
		Backups:       filesystem.BackupStore{DataRoot: root},
		ManagedRoutes: store, ManagedFQDN: store, Delivered: store, Journal: store,
		Clock: application.ClockFunc(deps.Now), Entropy: rand.Reader,
	})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	deliveryGate := application.NewDeliveryGate()
	automaticDelivery, err := application.NewAutomaticDeliveryService(application.AutomaticDeliveryConfig{
		Devices: devices, Deployments: journaledDeployments{attempts: deploymentAttempts, logger: logger}, Outputs: publication, Gate: deliveryGate,
	})
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	origin := "http://" + listener.Addr().String()
	server, err := httpapi.New(origin, serveBackend{PublicationService: publication, deployments: deployments, deploymentAttempts: deploymentAttempts, devices: devices, deviceCleanups: deviceCleanups, deliveryGate: deliveryGate}, logger)
	if err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "composition_invalid")
		return 1
	}
	if options.DesktopToken != "" {
		server.RequireDesktopToken(options.DesktopToken)
	}
	server.SetVersion(version)
	// Recovery changes every copied subscription address, so the new port is
	// persisted only once the server is composed and nothing but readiness is
	// left. A composition failure keeps the previous port.
	if replacingDesktopPort {
		if err := filesystem.ReplaceDesktopPort(root, savedDesktopPort, tcp.Port); err != nil {
			logResult(logger, "serve", "", "", "failed", 0, started, "desktop_port_unavailable")
			return 1
		}
	}
	if _, err := fmt.Fprintln(stdout, origin); err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "output_failed")
		return 1
	}
	// A binary built without the generated control surface still serves the API.
	// Saying so here is the difference between a one-line fix and an operator
	// concluding the product is broken. The record carries fields rather than a
	// message because this logger deliberately drops the message key.
	if server.UIAvailable() {
		logger.Info("serve", "operation", "serve", "origin", origin, "control_surface", "embedded")
	} else {
		logger.Warn("serve", "operation", "serve", "origin", origin, "control_surface", "absent",
			"detail", "the API is available and the browser page is not",
			"remedy", "pwsh -NoLogo -NoProfile -File tools/dev.ps1 up")
	}
	if testBuild {
		// Said once at start so a log of this process never passes for a
		// release run (ADR 0052).
		logger.Warn("serve", "operation", "serve", "build", "test", "device_policy", "documentation_ranges", "secret_store", "memory", "device_dial", "refused")
	}
	signalCtx, stopSignals := deps.SignalContext(deps.Context)
	defer stopSignals()
	ctx, cancel := context.WithCancel(signalCtx)
	// Every served request belongs to the process lifecycle. On either a CLI
	// signal or a desktop lease/signal, a deployment receives cancellation and
	// starts its detached rollback before Shutdown waits for the handler.
	server.CancelRequestsWith(ctx)
	// The timer lives inside the process that serves the files, because a
	// separate worker would need its own copy of the same decisions. It starts
	// unconditionally and does nothing until a list says it should: the default
	// rule is off, so nothing reaches the network on a timer until an operator
	// says so.
	scheduler := startScheduler(ctx, publication, automaticDelivery, logger, deps)
	defer func() {
		cancel()
		scheduler()
	}()
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	browserCtx, stopBrowser := context.WithCancel(ctx)
	var browser sync.WaitGroup
	defer func() {
		stopBrowser()
		browser.Wait()
	}()
	if options.OpenBrowser && server.UIAvailable() {
		browser.Add(1)
		go func() {
			defer browser.Done()
			if err := openBrowserWhenReady(browserCtx, origin, deps.OpenBrowser); err != nil && browserCtx.Err() == nil {
				logger.Warn("browser", "operation", "browser", "error_code", "browser_open_failed", "origin", origin)
			}
		}()
	}
	var serveErr error
	serverStopped := false
	select {
	case serveErr = <-served:
		serverStopped = true
	case <-ctx.Done():
	}
	// A failed listener also ends the process lifecycle. Cancel before joining
	// the scheduler, and drain active requests before closing their store: a
	// deployment may need its detached two-minute rollback plus a drain margin.
	cancel()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), shutdownRecoveryBudget)
	defer shutdownCancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "shutdown_failed")
		return 1
	}
	if !serverStopped {
		serveErr = <-served
	}
	if serveErr != nil {
		logResult(logger, "serve", "", "", "failed", 0, started, "serve_failed")
		return 1
	}
	return 0
}

// schedulerTick is how often the process asks what is due. It is not the
// refresh interval: the coarsest rule is daily, and a minute of drift on a
// daily list is not worth a wake-up that reads the clock more often.
const schedulerTick = time.Minute

// startScheduler runs the due-refresh loop until the context ends and returns
// the function that waits for it. Each tick is bounded and its outcome logged,
// so an operator reading the log can tell a quiet timer from a broken one.
func startScheduler(ctx context.Context, list *application.PublicationService, deliveries *application.AutomaticDeliveryService, logger *slog.Logger, deps runtimeDeps) func() {
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			ticker := deps.NewDelayTicker(schedulerTick)
			select {
			case <-ctx.Done():
				ticker.Stop()
				return
			case <-ticker.Chan():
			}
			ticker.Stop()
			publicationCtx, cancelPublication := context.WithTimeout(ctx, 10*time.Minute)
			runs, err := list.RunDueRefreshes(publicationCtx)
			cancelPublication()
			if err != nil {
				logger.Warn("scheduler", "operation", "schedule", "status", "failed", "error_code", "due_refresh_failed")
				continue
			}
			// Delivery derives independent per-attempt budgets from shutdown, not
			// from the publication deadline or a sibling's elapsed time.
			runs = deliveries.Deliver(ctx, runs)
			for _, run := range runs {
				status := "succeeded"
				if run.Error != "" || (run.Built == 0 && len(run.Failures) > 0) {
					status = "failed"
				} else if len(run.Failures) > 0 || len(run.DeliveryFailures) > 0 {
					status = "partial"
				}
				for _, failure := range run.Failures {
					logger.Warn("scheduler output", "operation", "schedule", "list", run.ProfileID,
						"output", failure.OutputID, "target", failure.TargetID, "status", "failed",
						"error_code", failure.Code)
				}
				for _, failure := range run.DeliveryFailures {
					logger.Warn("scheduler delivery", "operation", "schedule", "list", run.ProfileID,
						"output", failure.OutputID, "device", failure.DeviceID, "artifact", failure.ArtifactID,
						"status", "failed", "error_code", failure.Code)
				}
				logger.Info("scheduler", "operation", "schedule", "list", run.ProfileID, "status", status,
					"count", run.Built, "failures", len(run.Failures), "delivered", run.Delivered,
					"delivery_failures", len(run.DeliveryFailures))
			}
		}
	}()
	return func() { <-done }
}

// serveBackend is the one place the two services are presented as a single
// surface to the HTTP layer. It also holds the process-wide delivery gate: a
// manual request must not overlap an automatic delivery or another manual
// request while they read, change and replace device ownership state.
type serveBackend struct {
	*application.PublicationService
	deployments        *application.DeploymentService
	deploymentAttempts *application.DeploymentAttemptService
	devices            *application.DeviceService
	deviceCleanups     *application.DeviceCleanupService
	deliveryGate       *application.DeliveryGate
}

func (b serveBackend) ExportConfigTransfer(ctx context.Context) ([]byte, error) {
	return b.PublicationService.ExportConfigTransfer(ctx)
}

func (b serveBackend) PreviewConfigTransfer(payload []byte) (application.ConfigTransferPreview, error) {
	preview, _, err := b.PublicationService.PreviewConfigTransfer(payload, b.devices.ValidateTransferDevice)
	return preview, err
}

func (b serveBackend) ApplyConfigTransfer(ctx context.Context, digest string, payload []byte) (application.ConfigTransferCounts, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.ConfigTransferCounts{}, err
	}
	defer release()
	return b.PublicationService.ApplyConfigTransfer(ctx, digest, payload, b.devices.ValidateTransferDevice)
}

func (b serveBackend) SecretStoreAvailable() bool { return b.devices.SecretStoreAvailable() }

func (b serveBackend) DeviceCardsPage(ctx context.Context, afterID string) (application.DeviceCardPage, error) {
	return b.devices.DeviceCardsPage(ctx, afterID)
}

func (b serveBackend) RegisterDevice(ctx context.Context, targetID, name, address, account, interfaceName string) (application.Device, error) {
	return b.devices.RegisterDevice(ctx, targetID, name, address, account, interfaceName)
}

func (b serveBackend) UpdateDevice(ctx context.Context, id, name, address, account, interfaceName string) (application.Device, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Device{}, err
	}
	defer release()
	return b.devices.UpdateDevice(ctx, id, name, address, account, interfaceName)
}

func (b serveBackend) SetOutputDevice(ctx context.Context, outputID, deviceID string) (application.Output, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Output{}, err
	}
	defer release()
	if deviceID == "" {
		return b.PublicationService.SetOutputDevice(ctx, outputID, nil)
	}
	device, err := b.devices.Device(ctx, deviceID)
	if err != nil {
		return application.Output{}, err
	}
	return b.PublicationService.SetOutputDevice(ctx, outputID, &device)
}

// DeleteProfile and RemoveOutput clear output-to-device bindings, so they take
// the same gate as every other binding change (ADR 0031): an automatic delivery
// either finishes before the retirement or reads the retired output afterwards
// and finds nothing to deliver.
func (b serveBackend) DeleteProfile(ctx context.Context, id string) (time.Time, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return time.Time{}, err
	}
	defer release()
	return b.PublicationService.DeleteProfile(ctx, id)
}

func (b serveBackend) RemoveOutput(ctx context.Context, id string) (time.Time, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return time.Time{}, err
	}
	defer release()
	return b.PublicationService.RemoveOutput(ctx, id)
}

// The device forms of retirement hold the gate through every removal and the
// retirement after it, as a send holds it through its lifecycle: no automatic
// delivery may write the same objects back between the two.
func (b serveBackend) DeleteProfileCleaningDevices(ctx context.Context, id string) (application.Retirement, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Retirement{}, err
	}
	defer release()
	return b.deviceCleanups.DeleteProfile(ctx, id)
}

func (b serveBackend) RemoveOutputCleaningDevices(ctx context.Context, id string) (application.Retirement, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Retirement{}, err
	}
	defer release()
	return b.deviceCleanups.RemoveOutput(ctx, id)
}

func (b serveBackend) ProfileDeviceObjects(ctx context.Context, id string) ([]application.DeviceObjects, error) {
	return b.deviceCleanups.ProfileDeviceObjects(ctx, id)
}

func (b serveBackend) OutputDeviceObjects(ctx context.Context, id string) ([]application.DeviceObjects, error) {
	return b.deviceCleanups.OutputDeviceObjects(ctx, id)
}

func (b serveBackend) ForgetDevice(ctx context.Context, id string) error {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return err
	}
	defer release()
	return b.devices.ForgetDevice(ctx, id)
}

// SaveDeviceCredential holds the delivery gate through the check as well as the
// write, as a preview holds it through its probe: an address edit between the
// two would keep a password checked against a destination it no longer names.
func (b serveBackend) SaveTypedDeviceCredential(ctx context.Context, id, secret, kind string, expected *application.DeviceConnectionSnapshot) (application.Device, application.CredentialCheck, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Device{}, application.CredentialCheck{}, err
	}
	defer release()
	return b.devices.SaveTypedCredential(ctx, id, secret, kind, expected)
}

func (b serveBackend) RemoveDeviceCredential(ctx context.Context, id string) (application.Device, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Device{}, err
	}
	defer release()
	return b.devices.RemoveCredential(ctx, id)
}

func (b serveBackend) EnableAutoDelivery(ctx context.Context, id, secret string, expected *application.DeviceConnectionSnapshot) (application.Device, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Device{}, err
	}
	defer release()
	return b.devices.EnableAutoDelivery(ctx, id, secret, expected)
}

// journaledDeployments records every scheduled send in the deployment attempt
// journal, so an automatic delivery is as visible to the profile page as one an
// operator confirmed. The record never decides the send (see DeployUnattended):
// a journal fault is logged here, with the identities it concerns and no secret,
// and the deployment's own result is what the delivery reports.
type journaledDeployments struct {
	attempts *application.DeploymentAttemptService
	logger   *slog.Logger
}

func (j journaledDeployments) Deploy(ctx context.Context, command application.DeployCommand) (application.DeployResult, error) {
	var raw [16]byte
	id := ""
	if _, err := io.ReadFull(rand.Reader, raw[:]); err == nil {
		id = hex.EncodeToString(raw[:])
	}
	outcome := j.attempts.DeployUnattended(ctx, id, command)
	if outcome.JournalErr != nil {
		j.logger.Warn("automatic delivery was not fully recorded", "operation", "serve", "artifact_id", command.ArtifactID, "device_id", command.SavedDeviceID, "error", outcome.JournalErr.Error())
	}
	return outcome.Result, outcome.Err
}

func (b serveBackend) DisableAutoDelivery(ctx context.Context, id string) (application.Device, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.Device{}, err
	}
	defer release()
	return b.devices.DisableAutoDelivery(ctx, id)
}

func (b serveBackend) DeployableTargets() []application.DeployableTarget {
	return b.deployments.DeployableTargets()
}

func (b serveBackend) DeployPlan(ctx context.Context, command application.DeployCommand) (application.DeployPlan, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.DeployPlan{}, err
	}
	defer release()
	resolved, err := b.deployments.ResolveDeviceConnection(ctx, command, b.devices)
	if err != nil {
		return application.DeployPlan{}, err
	}
	return b.deployments.Plan(ctx, resolved)
}

func (b serveBackend) DeployAttempt(ctx context.Context, id string, command application.DeployCommand) (application.DeploymentAttempt, error) {
	release, err := b.deliveryGate.Acquire(ctx)
	if err != nil {
		return application.DeploymentAttempt{}, fmt.Errorf("%w: %w", application.ErrDeploymentNotStarted, err)
	}
	defer release()
	resolved, err := b.deployments.ResolveDeviceConnection(ctx, command, b.devices)
	if err != nil {
		return application.DeploymentAttempt{}, fmt.Errorf("%w: %w", application.ErrDeploymentNotStarted, err)
	}
	return b.deploymentAttempts.Deploy(ctx, id, resolved)
}

func (b serveBackend) DeploymentAttempt(ctx context.Context, id string) (application.DeploymentAttempt, error) {
	return b.deploymentAttempts.Attempt(ctx, id)
}
