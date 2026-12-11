package application

import (
	"context"
	"errors"
	"fmt"
	"net/netip"

	"github.com/Muratovnik/routevane/internal/domain"
	"go4.org/netipx"
)

type RouterComparison struct {
	Groups []FQDNComparison        `json:"groups"`
	Routes []StaticRouteComparison `json:"routes"`
}

type FQDNComparison struct {
	Name               string   `json:"name"`
	Description        string   `json:"description"`
	Interface          string   `json:"interface"`
	Gateway            string   `json:"gateway"`
	Auto               bool     `json:"auto"`
	Reject             bool     `json:"reject"`
	Ambiguous          bool     `json:"ambiguous"`
	Excluded           bool     `json:"excluded"`
	Entries            []string `json:"entries"`
	OnRouter           int      `json:"on_router"`
	AfterSend          int      `json:"after_send"`
	UncoveredOnRouter  []string `json:"uncovered_on_router"`
	UncoveredAfterSend []string `json:"uncovered_after_send"`
}

type StaticRouteComparison struct {
	Prefix         string `json:"prefix"`
	Description    string `json:"description"`
	Interface      string `json:"interface"`
	Covered        bool   `json:"covered"`
	RemovalCommand string `json:"removal_command,omitempty"`
}

type RouteChanges struct {
	Upsert []string `json:"upsert"`
	Remove []string `json:"remove"`
}

type fqdnComparator interface {
	CompareFQDNGroups(context.Context, DeviceInfo, Connection, DeployArtifact) ([]FQDNComparison, error)
}

func (s *DeploymentService) previewRoutes(ctx context.Context, plan *DeployPlan, command DeployCommand, target domain.TargetDefinition, managed ManagedRouteDeployer, device DeviceInfo, artifact DeployArtifact) error {
	if s.config.ManagedRoutes == nil {
		return ErrDeployComposition
	}
	scope, err := managed.ManagedRouteScope(target, command.Connection.Redacted())
	if err != nil {
		return err
	}
	prior, err := s.config.ManagedRoutes.ManagedRouteOwnership(ctx, scope)
	if err != nil {
		return err
	}
	if prior.Scope != scope {
		return ErrDeployComposition
	}
	desired, err := managed.DesiredManagedRoutes(artifact)
	if err != nil {
		return err
	}
	current, err := managed.CurrentManagedRoutes(ctx, device, command.Connection)
	if err != nil {
		return err
	}
	mutation, _, err := reconcileManagedRoutes(prior, artifact.OutputID, desired, current)
	if err != nil && !(command.Compare && errors.Is(err, ErrRouteOwnershipConflict)) {
		return err
	}
	if err == nil {
		changes := RouteChanges{Upsert: []string{}, Remove: []string{}}
		for _, r := range mutation.Upsert {
			changes.Upsert = append(changes.Upsert, r.Prefix.String())
		}
		for _, p := range mutation.Remove {
			changes.Remove = append(changes.Remove, p.String())
		}
		plan.RouteChanges = &changes
	}
	if !command.Compare {
		return nil
	}
	var coverage netipx.IPSetBuilder
	exact := make(map[netip.Prefix]bool, len(desired))
	for _, r := range desired {
		exact[r.Prefix] = true
		coverage.AddPrefix(r.Prefix)
	}
	set, err := coverage.IPSet()
	if err != nil {
		return err
	}
	owned := make(map[string]bool, len(prior.Routes))
	for _, r := range prior.Routes {
		owned[r.Prefix.String()] = r.CreatedByRoutevane
	}
	comparison := &RouterComparison{Groups: []FQDNComparison{}, Routes: []StaticRouteComparison{}}
	for _, r := range current {
		key := r.Prefix.String()
		if owned[key] && !r.Protected {
			continue
		}
		item := StaticRouteComparison{Prefix: key, Description: r.Description, Interface: device.Interface, Covered: !r.Protected && set.ContainsPrefix(r.Prefix)}
		// Coverage by a wider network cannot preserve the priority of a withdrawn
		// more-specific route over competing routes on other interfaces.
		if item.Covered && exact[r.Prefix] {
			item.RemovalCommand = r.RemovalCommand
		}
		comparison.Routes = append(comparison.Routes, item)
	}
	plan.Comparison = comparison
	return nil
}

func (s *DeploymentService) previewFQDN(ctx context.Context, plan *DeployPlan, command DeployCommand, fqdn ManagedFQDNDeployer, device DeviceInfo, artifact DeployArtifact) error {
	if s.config.ManagedFQDN == nil {
		return ErrDeployComposition
	}
	endpoint, err := fqdn.FQDNEndpoint(command.Connection.Redacted())
	if err != nil {
		return err
	}
	prior, err := s.config.ManagedFQDN.ManagedFQDNOwnership(ctx, endpoint, artifact.OutputID)
	if err != nil {
		return err
	}
	if prior.Endpoint != endpoint || prior.OutputID != artifact.OutputID || prior.Validate() != nil {
		return ErrDeployComposition
	}
	artifact.OwnedFQDNGroups = prior.Groups
	if command.Compare {
		compare, ok := fqdn.(fqdnComparator)
		if !ok {
			return fmt.Errorf("%w: FQDN comparison unavailable", ErrDeployComposition)
		}
		groups, err := compare.CompareFQDNGroups(ctx, device, command.Connection, artifact)
		if err != nil {
			return err
		}
		plan.Comparison = &RouterComparison{Groups: groups, Routes: []StaticRouteComparison{}}
		return nil
	}
	plan.FQDNChanges, err = fqdn.PreviewFQDNGroups(ctx, device, command.Connection, artifact)
	return err
}
