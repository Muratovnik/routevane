package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/planjson"
	"github.com/Muratovnik/routevane/internal/planner"
)

// CompositionForecast measures one composition against the target's rule
// budget, any file bounds the renderer can project, and the publication
// snapshot size. A fit is measured at the planning cutoff.
type CompositionForecast struct {
	TargetID string `json:"target_id"`
	// Zero means the target declares no rule bound.
	MaximumRules   int  `json:"maximum_rules"`
	ProjectedRules int  `json:"projected_rules"`
	Fits           bool `json:"fits"`
	// CapacityLimit explains a refusal when the rule count alone fits.
	CapacityLimit *CapacityLimit `json:"capacity_limit,omitempty"`
	// PerList attributes the planned rules to the lists that produced
	// them, so an overflowing composition is reduced by name rather than by
	// guesswork. Its sum may be larger than ProjectedRules: a renderer collapses
	// and deduplicates format-identical rules, and that saving belongs to the
	// file rather than to any one list.
	PerList  []ListRuleForecast  `json:"per_list"`
	Overlaps CompositionOverlaps `json:"overlaps"`
	// Missing lists are excluded from this partial calculation, never counted
	// as zero. Fits is false until the entire composition can be measured.
	IncompleteLists []string `json:"incomplete_lists,omitempty"`
}

// CapacityLimit distinguishes a format refusal (groups or bytes) from the
// snapshot_bytes needed to retain a publication's routing decisions.
type CapacityLimit struct {
	Kind      string `json:"kind"`
	Projected int    `json:"projected"`
	Maximum   int    `json:"maximum"`
}

type OverlapValue struct {
	RuleKind domain.RuleKind `json:"rule_kind"`
	Value    string          `json:"value"`
	Lists    []string        `json:"lists"`
}

type CompositionOverlap struct {
	Kind     string        `json:"kind"`
	Entry    OverlapValue  `json:"entry"`
	Covering *OverlapValue `json:"covering,omitempty"`
}

// CompositionOverlaps is a bounded explanation, not a count of saved rules.
// Truncation applies to details; only ProjectedRules describes the whole file.
type CompositionOverlaps struct {
	Items     []CompositionOverlap `json:"items"`
	Truncated bool                 `json:"truncated"`
	// Summary is the complete undirected list adjacency graph. Unlike Items,
	// it is not capped: a forecast with many diagnostic relations still names
	// every list pair that overlaps.
	Summary []CompositionOverlapSummary `json:"summary,omitempty"`
}

// CompositionOverlapSummary is one stable row of the overlap adjacency graph.
// Overlaps never contains ListID itself.
type CompositionOverlapSummary struct {
	ListID   string   `json:"list_id"`
	Overlaps []string `json:"overlaps"`
}

func forecastOverlaps(plan domain.RoutingPlan) CompositionOverlaps {
	const detailLimit = 100
	analysis := planner.AnalyzeRuleOverlaps(plan.Rules, detailLimit)
	result := CompositionOverlaps{Items: make([]CompositionOverlap, 0, len(analysis.Items)), Truncated: analysis.Truncated, Summary: make([]CompositionOverlapSummary, 0, len(plan.Lists))}
	value := func(entry planner.OverlapValue) OverlapValue {
		return OverlapValue{RuleKind: entry.RuleKind, Value: entry.Value, Lists: entry.Lists}
	}
	for _, item := range analysis.Items {
		mapped := CompositionOverlap{Kind: item.Kind, Entry: value(item.Entry)}
		if item.Covering != nil {
			covering := value(*item.Covering)
			mapped.Covering = &covering
		}
		result.Items = append(result.Items, mapped)
	}
	// The planner summary contains only lists that participated in a
	// relation. Forecasts must state one row for every selected list,
	// including a list that contributed zero rules, so construct rows in the
	// plan's canonical list order and fill absent adjacency with an empty set.
	byList := make(map[string][]string, len(analysis.Summary))
	for _, row := range analysis.Summary {
		byList[row.ListID] = append([]string(nil), row.Overlaps...)
	}
	for _, listID := range plan.Lists {
		overlaps := byList[listID]
		if overlaps == nil {
			overlaps = []string{}
		}
		result.Summary = append(result.Summary, CompositionOverlapSummary{ListID: listID, Overlaps: overlaps})
	}
	return result
}

// ListRuleForecast is one list's share of a forecast plan.
type ListRuleForecast struct {
	ListID string `json:"list_id"`
	Rules  int    `json:"rules"`
}

// ForecastRequest describes a draft and the output settings that affect
// planning or size. ProfileID selects the same composition checks as editing
// that profile. An omitted ID uses the defaults for a new profile.
type ForecastRequest struct {
	ProfileComposition
	ProfileID            string   `json:"profile_id,omitempty"`
	Targets              []string `json:"targets,omitempty"`
	KeepAddressesTargets []string `json:"keep_addresses_targets,omitempty"`
	FQDNGroupPrefix      string   `json:"fqdn_group_prefix,omitempty"`
}

// ForecastComposition answers what a composition would cost on each requested
// target, before a profile, an output, an attempt, or an artifact exists. It is a
// read: the composition travels as an argument, the profile it builds is a value
// that never reaches the store, and nothing on this path writes.
//
// An empty target set means every selectable target, which is what a screen
// offering the choice needs; a named set is answered in sorted order, so the
// same request always produces the same document.
func (s *PublicationService) ForecastComposition(ctx context.Context, requested ProfileComposition, targetIDs []string) ([]CompositionForecast, error) {
	return s.ForecastCompositionKeeping(ctx, ForecastRequest{ProfileComposition: requested, Targets: targetIDs})
}

func (s *PublicationService) forecastProfile(ctx context.Context, request ForecastRequest) (Profile, error) {
	if request.ProfileID != "" {
		current, err := s.Profile(ctx, request.ProfileID)
		if err != nil {
			return Profile{}, err
		}
		return s.editedProfile(current, request.ProfileComposition)
	}
	composition, err := s.validCompositionWithDefaultPriority(ctx, request.ProfileComposition)
	if err != nil {
		return Profile{}, err
	}
	// A profile-local domain override carries the 32 hex characters of its
	// profile ID in its provenance. Reserve the same width for the snapshot
	// without generating or storing a new identity.
	return Profile{
		ID:    strings.Repeat("0", 32),
		Lists: composition.Lists, Categories: composition.Categories,
		Exclusions: composition.Exclusions, ListDomains: composition.ListDomains,
		Priority: composition.Priority,
	}, nil
}

// ForecastCompositionKeeping is ForecastComposition for a profile some of whose
// formats keep addresses beside the domains that cover them (ADR 0057). Those
// formats plan the way their build will, so the forecast counts the addresses the
// file will hold. Each named format must be among the forecast targets and able
// to take both kinds of rule: a setting the format cannot have is refused, not
// silently forecast as off. The optional prefix sizes the FQDN output using
// the same names that its next build will write.
func (s *PublicationService) ForecastCompositionKeeping(ctx context.Context, request ForecastRequest) ([]CompositionForecast, error) {
	profile, err := s.forecastProfile(ctx, request)
	if err != nil {
		return nil, err
	}
	targets, err := s.forecastTargets(request.Targets)
	if err != nil {
		return nil, err
	}
	keep, err := s.forecastKeepAddresses(targets, request.KeepAddressesTargets)
	if err != nil {
		return nil, err
	}
	fqdnPrefix := request.FQDNGroupPrefix
	if fqdnPrefix != "" && (!slices.Contains(targets, "keenetic-dns") || ValidateFQDNPrefix("keenetic-dns", fqdnPrefix) != nil) {
		return nil, ErrFQDNPrefix
	}
	cutoff := s.config.Clock.Now().UTC()
	forecasts := make([]CompositionForecast, 0, len(targets))
	for _, targetID := range targets {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		output := Output{TargetID: targetID, KeepAddresses: keep[targetID]}
		if targetID == "keenetic-dns" {
			output.FQDNGroupPrefix = fqdnPrefix
		}
		forecast, err := s.forecastTarget(ctx, profile, output, cutoff)
		if err != nil {
			return nil, err
		}
		forecasts = append(forecasts, forecast)
	}
	return forecasts, nil
}

// forecastTargets normalizes the requested target set against the catalog. An
// unknown id is refused rather than dropped: a caller that asked about a device
// and received nothing about it would read the silence as a fit.
func (s *PublicationService) forecastTargets(requested []string) ([]string, error) {
	if len(requested) == 0 {
		ids := make([]string, 0, len(s.config.Targets))
		for id := range s.config.Targets {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		return ids, nil
	}
	if len(requested) > maxCompositionItems {
		return nil, fmt.Errorf("invalid forecast targets")
	}
	ids := domain.StableStrings(requested)
	for _, id := range ids {
		if _, known := s.config.Targets[id]; !known {
			return nil, fmt.Errorf("invalid forecast target")
		}
	}
	return ids, nil
}

// forecastKeepAddresses names the forecast targets that plan with addresses
// kept beside their domains.
func (s *PublicationService) forecastKeepAddresses(targets, requested []string) (map[string]bool, error) {
	if len(requested) > maxCompositionItems {
		return nil, fmt.Errorf("invalid forecast targets")
	}
	keep := make(map[string]bool, len(requested))
	for _, id := range requested {
		target, known := s.config.Targets[id]
		if !known || !slices.Contains(targets, id) || !target.Constraints.TakesNamesAndAddresses() {
			return nil, fmt.Errorf("invalid forecast target")
		}
		keep[id] = true
	}
	return keep, nil
}

// forecastTarget plans the composition for one target with that target's rule
// bound lifted, then measures the finished plan against the real bound.
//
// The bound is not an input to planning. PrepareLists already plans against
// a copy with MaxRules cleared, and the limit exists only as the last gate in
// PreflightPlan, which computes the projection and then refuses. So lifting it
// changes nothing about which rules the plan holds and only decides whether
// that refusal fires — and predicting that refusal is the whole point, which it
// cannot do from behind it.
func (s *PublicationService) forecastTarget(ctx context.Context, profile Profile, output Output, cutoff time.Time) (CompositionForecast, error) {
	target, renderer, err := s.target(output.TargetID)
	if err != nil {
		return CompositionForecast{}, fmt.Errorf("invalid forecast target")
	}
	renderer = rendererWithContext(ctx, renderer)
	forecast := CompositionForecast{TargetID: target.ID, MaximumRules: target.Constraints.MaxRules}
	options := output.PlannerOptions()
	unbounded := target
	unbounded.Constraints.MaxRules = 0
	prepared, _, err := s.prepareProfileAt(ctx, profile, unbounded, renderer, cutoff, options, &forecast)
	var incomplete []string
	if unavailableForecastCoverage(err) {
		// Publication is still all-or-nothing. Inspection can retain the complete
		// lists, using the same strict preparation and the same observation cut.
		var available []string
		for _, id := range s.ResolvedLists(profile) {
			one := Profile{Lists: []string{id}, ListDomains: profile.ListDomains}
			_, _, listErr := s.prepareProfileAt(ctx, one, unbounded, renderer, cutoff, options, nil)
			if unavailableForecastCoverage(listErr) {
				incomplete = append(incomplete, id)
			} else if listErr != nil {
				return CompositionForecast{}, listErr
			} else {
				available = append(available, id)
			}
		}
		if len(available) == 0 {
			return CompositionForecast{TargetID: target.ID, MaximumRules: target.Constraints.MaxRules,
				IncompleteLists: incomplete, PerList: []ListRuleForecast{},
				Overlaps: CompositionOverlaps{Items: []CompositionOverlap{}}}, nil
		}
		subset := Profile{Lists: available, Priority: available, ListDomains: profile.ListDomains}
		prepared, _, err = s.prepareProfileAt(ctx, subset, unbounded, renderer, cutoff, options, &forecast)
	}
	if err != nil {
		return CompositionForecast{}, err
	}
	// A zero contribution is useful inside a larger plan. An entirely empty
	// artifact is refused by every file renderer and must not be offered as a fit.
	if forecast.ProjectedRules == 0 {
		return CompositionForecast{TargetID: target.ID, MaximumRules: target.Constraints.MaxRules,
			IncompleteLists: s.ResolvedLists(profile), PerList: []ListRuleForecast{},
			Overlaps: CompositionOverlaps{Items: []CompositionOverlap{}}}, nil
	}
	forecast.IncompleteLists = incomplete
	forecast.PerList = rulesPerList(prepared.Plan)
	if len(incomplete) != 0 || forecast.MaximumRules > 0 && forecast.ProjectedRules > forecast.MaximumRules {
		return forecast, nil
	}
	if err := ctx.Err(); err != nil {
		return CompositionForecast{}, err
	}
	limit, err := forecastArtifactLimit(prepared, renderer, output.FQDNGroupPrefix)
	if err != nil {
		return CompositionForecast{}, err
	}
	if err := ctx.Err(); err != nil {
		return CompositionForecast{}, err
	}
	if limit != nil {
		if limit.Kind == domain.ArtifactRules {
			// A catalog alias can declare a looser budget than the format.
			forecast.MaximumRules = limit.Maximum
		} else {
			forecast.CapacityLimit = &CapacityLimit{Kind: limit.Kind, Projected: limit.Projected, Maximum: limit.Maximum}
		}
		return forecast, nil
	}
	// Only otherwise publishable targets need a snapshot measurement. Count
	// the same encoding Build saves: exclusions, sightings and labels make
	// rule counts or final file sizes unreliable proxies for this bound.
	snapshot, err := planjson.Encode(prepared.Plan)
	if err != nil {
		return CompositionForecast{}, fmt.Errorf("%w: encode plan snapshot: %w", ErrPreflight, err)
	}
	if err := ctx.Err(); err != nil {
		return CompositionForecast{}, err
	}
	// A diagnostic alias publishes this exact JSON as its file. The alias
	// can impose a smaller byte budget than the snapshot store does.
	if maximum := target.Constraints.MaxArtifactSize; target.RendererID == domain.RawJSONTargetDefinition().RendererID &&
		maximum > 0 && maximum < planjson.MaxBytes && len(snapshot) > maximum {
		forecast.CapacityLimit = &CapacityLimit{Kind: domain.ArtifactBytes, Projected: len(snapshot), Maximum: maximum}
		return forecast, nil
	}
	if len(snapshot) > planjson.MaxBytes {
		forecast.CapacityLimit = &CapacityLimit{Kind: "snapshot_bytes", Projected: len(snapshot), Maximum: planjson.MaxBytes}
		return forecast, nil
	}
	forecast.Fits = true
	return forecast, nil
}

// Only pure renderers opt in. Forecasts must not start a plugin's Render
// operation to find a file size that its projection contract cannot express.
type artifactSizer interface {
	ProjectedArtifactSize(domain.RoutingPlan, string) (int, error)
}

func forecastArtifactLimit(prepared PreparedPlan, renderer Renderer, prefix string) (*domain.ArtifactLimitError, error) {
	sizer, ok := renderer.(artifactSizer)
	if !ok {
		return nil, nil
	}
	size, err := sizer.ProjectedArtifactSize(cloneRoutingPlan(prepared.Plan), prefix)
	maximum := prepared.Target.Constraints.MaxArtifactSize
	var limit *domain.ArtifactLimitError
	if err != nil {
		if !errors.As(err, &limit) {
			return nil, fmt.Errorf("%w: invalid artifact projection: %w", ErrPreflight, err)
		}
		if limit.Kind != domain.ArtifactBytes || maximum == 0 || maximum >= limit.Maximum {
			return limit, nil
		}
		// The catalog alias declares a tighter byte budget than its renderer.
		size = limit.Projected
	}
	if size <= 0 {
		return nil, fmt.Errorf("%w: invalid projected artifact size", ErrPreflight)
	}
	if maximum > 0 && size > maximum {
		return &domain.ArtifactLimitError{Kind: domain.ArtifactBytes, Projected: size, Maximum: maximum}, nil
	}
	return nil, nil
}

// rulesPerList groups a plan's rules by the list each rule is attributed
// to. Every planned list appears, including one that contributed nothing: a
// zero is a fact an operator deciding what to drop needs, and an absent row
// would read as an unanswered question rather than as an empty share.
func rulesPerList(plan domain.RoutingPlan) []ListRuleForecast {
	counts := make(map[string]int, len(plan.Lists))
	for _, rule := range plan.Rules {
		counts[rule.ListID]++
	}
	// plan.Lists is canonical — sorted, unique, and a superset of every
	// rule's attribution, both checked by preflight — so it supplies the order
	// and the completeness rule without a second sort.
	perList := make([]ListRuleForecast, 0, len(plan.Lists))
	for _, listID := range plan.Lists {
		perList = append(perList, ListRuleForecast{ListID: listID, Rules: counts[listID]})
	}
	return perList
}

func unavailableForecastCoverage(err error) bool {
	return errors.Is(err, ErrPartialCoverage) || errors.Is(err, ErrNotFound) || errors.Is(err, ErrObservationRevisionChanged)
}
