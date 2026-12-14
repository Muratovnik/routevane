package application

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/planner"
)

// RuleLimitError keeps the only safe details an operator can act on while
// still matching ErrRuleLimit for existing callers.
type RuleLimitError struct {
	Projected int
	Maximum   int
}

func (e *RuleLimitError) Error() string {
	return fmt.Sprintf("projected rule count %d exceeds %d", e.Projected, e.Maximum)
}

func (e *RuleLimitError) Unwrap() error { return ErrRuleLimit }

// PreflightPlan is deliberately independent from Render. It refuses malformed,
// stale, incompatible, non-canonical, or hash-injected plans before any format
// implementation sees them.
func PreflightPlan(plan domain.RoutingPlan, target domain.TargetDefinition, renderer Renderer, cutoff time.Time) error {
	_, err := preflightPlan(plan, target, renderer, cutoff, true)
	return err
}

// A profile is checked before and after priority assignment. Only the final
// projection counts against the rule budget and supplies the forecast count.
func preflightPlan(plan domain.RoutingPlan, target domain.TargetDefinition, renderer Renderer, cutoff time.Time, enforceRuleLimit bool) (int, error) {
	if err := validatePlan(plan, target, renderer, cutoff); err != nil {
		return 0, err
	}
	projected, err := renderer.ProjectedRuleCount(cloneRoutingPlan(plan))
	if err != nil {
		return 0, fmt.Errorf("%w: invalid renderer projection: %w", ErrPreflight, err)
	}
	if projected < 0 {
		return 0, fmt.Errorf("%w: invalid renderer projection", ErrPreflight)
	}
	if enforceRuleLimit && target.Constraints.MaxRules > 0 && projected > target.Constraints.MaxRules {
		return 0, fmt.Errorf("%w: %w", ErrPreflight, &RuleLimitError{Projected: projected, Maximum: target.Constraints.MaxRules})
	}
	if plan.SemanticHash == "" || plan.SemanticHash != planner.SemanticHash(plan, target) {
		return 0, fmt.Errorf("%w: semantic hash", ErrPreflight)
	}
	return projected, nil
}

func validatePlan(plan domain.RoutingPlan, target domain.TargetDefinition, renderer Renderer, cutoff time.Time) error {
	if renderer == nil || cutoff.IsZero() || plan.InterfaceVersion != domain.RoutingPlanInterfaceVersion || plan.PolicyVersion != planner.PolicyVersion || plan.TargetID != target.ID || plan.FormatKey != target.FormatKey || plan.ObservationCutoff.IsZero() || !plan.ObservationCutoff.Equal(cutoff.UTC()) || domain.ValidateSlug(target.ID) != nil || domain.ValidateSlug(target.FormatKey) != nil || domain.ValidateSlug(target.RendererID) != nil || renderer.ID() != target.RendererID || renderer.Version() != target.FormatKey {
		return fmt.Errorf("%w: identity", ErrPreflight)
	}
	if len(plan.Lists) == 0 {
		return fmt.Errorf("%w: list set", ErrPreflight)
	}
	for i, listID := range plan.Lists {
		if domain.ValidateSlug(listID) != nil || (i > 0 && plan.Lists[i-1] >= listID) {
			return fmt.Errorf("%w: list set", ErrPreflight)
		}
	}
	supported := make(map[domain.RuleKind]struct{})
	for _, kind := range renderer.SupportedRuleKinds() {
		if !knownRuleKind(kind) {
			return fmt.Errorf("%w: renderer kinds", ErrPreflight)
		}
		if _, duplicate := supported[kind]; duplicate {
			return fmt.Errorf("%w: renderer kinds", ErrPreflight)
		}
		supported[kind] = struct{}{}
	}
	if len(supported) == 0 {
		return fmt.Errorf("%w: renderer kinds", ErrPreflight)
	}
	seenRules := make(map[string]struct{}, len(plan.Rules))
	lastRuleKey := ""
	for i, rule := range plan.Rules {
		if !rule.IsValid() || rule.Action != domain.ActionRoute || !slices.Contains(plan.Lists, rule.ListID) || !targetSupportsRule(target.Constraints, rule.Kind) {
			return fmt.Errorf("%w: invalid or target-incompatible rule", ErrPreflight)
		}
		if _, ok := supported[rule.Kind]; !ok {
			return fmt.Errorf("%w: renderer-incompatible rule", ErrPreflight)
		}
		if rule.ExpiresAt != nil && !rule.ExpiresAt.After(cutoff) {
			return fmt.Errorf("%w: stale rule", ErrPreflight)
		}
		if !canonicalStrings(rule.Labels) || !canonicalStrings(rule.ReasonCodes) || !canonicalStrings(rule.ProvenanceRefs) {
			return fmt.Errorf("%w: non-canonical rule metadata", ErrPreflight)
		}
		key := ruleSortKey(rule)
		if i > 0 && lastRuleKey >= key {
			return fmt.Errorf("%w: rule order", ErrPreflight)
		}
		lastRuleKey = key
		identity := rule.CandidateKey()
		if _, duplicate := seenRules[identity]; duplicate {
			return fmt.Errorf("%w: duplicate rule", ErrPreflight)
		}
		seenRules[identity] = struct{}{}
	}
	seenCoverage := make(map[string]struct{}, len(plan.Coverage))
	for _, coverage := range plan.Coverage {
		key := coverage.ListID + "\x00" + coverage.ComponentID
		if domain.ValidateSlug(coverage.ListID) != nil || domain.ValidateSlug(coverage.ComponentID) != nil || coverage.RuleCount < 0 {
			return fmt.Errorf("%w: invalid coverage", ErrPreflight)
		}
		if _, duplicate := seenCoverage[key]; duplicate {
			return fmt.Errorf("%w: duplicate coverage", ErrPreflight)
		}
		seenCoverage[key] = struct{}{}
		if !coverage.Complete {
			return uncoveredFromCoverage(plan.Coverage)
		}
	}
	return nil
}

func targetSupportsRule(constraints domain.TargetConstraints, kind domain.RuleKind) bool {
	switch kind {
	case domain.RuleDomainExact:
		return constraints.SupportsDomainExact
	case domain.RuleDomainSuffix:
		return constraints.SupportsDomainSuffix
	case domain.RuleIPv4:
		return constraints.SupportsIPv4
	case domain.RuleIPv6:
		return constraints.SupportsIPv6
	case domain.RulePrefix4:
		return constraints.SupportsPrefixes && constraints.SupportsIPv4
	case domain.RulePrefix6:
		return constraints.SupportsPrefixes && constraints.SupportsIPv6
	default:
		return false
	}
}

func knownRuleKind(kind domain.RuleKind) bool {
	switch kind {
	case domain.RuleDomainExact, domain.RuleDomainSuffix, domain.RuleIPv4, domain.RuleIPv6, domain.RulePrefix4, domain.RulePrefix6:
		return true
	default:
		return false
	}
}

func ruleSortKey(rule domain.RouteRule) string {
	return strings.Join([]string{string(rule.Kind), rule.CanonicalValue(), rule.ListID, rule.ComponentID, string(rule.SourceClass)}, "\x00")
}

func canonicalStrings(values []string) bool {
	stable := domain.StableStrings(values)
	return equalStrings(values, stable)
}
