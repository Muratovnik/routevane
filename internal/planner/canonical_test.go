package planner

import (
	"net/netip"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
)

// Pin the existing hash format with fixed vectors so that a change
// shared by the planner and preflight cannot silently change both answers.
func TestSemanticHashKeepsPublishedIdentity(t *testing.T) {
	target := domain.TargetDefinition{Constraints: domain.TargetConstraints{SupportsDomainSuffix: true, SupportsIPv4: true, MaxRules: 250, MaxArtifactSize: 8192}}
	empty := domain.RoutingPlan{InterfaceVersion: "m0-spike-v1", TargetID: "test", FormatKey: "mixed-v1", PolicyVersion: "test-policy", CatalogRevision: "revision"}
	for _, rules := range [][]domain.RouteRule{nil, {}} {
		plan := empty
		plan.Rules = rules
		if got := SemanticHash(plan, target); got != "b2f1e630d35779ac0936ae71b55779855377063c0f9426e9fea1477151247bfa" {
			t.Errorf("empty hash = %s", got)
		}
	}

	fixture := func() domain.RoutingPlan {
		plan := empty
		rule := domain.RouteRule{Kind: domain.RuleDomainSuffix, Domain: "www.example", ListID: "example", ComponentID: "web", Action: domain.ActionRoute, SourceClass: domain.SourceManual,
			Labels: []string{"Я", "А", "Я"}, ReasonCodes: []string{"z", "a", "a"}, ProvenanceRefs: []string{"second", "first"}}
		ip, err := domain.NewAddrRule(netip.MustParseAddr("192.0.2.7"), "example", "auth", domain.SourceOfficial, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		plan.Rules = []domain.RouteRule{ip, rule}
		plan.Excluded = []domain.Excluded{{Candidate: rule, Outcome: "rejected"}}
		from, err := domain.NewDomainResource("www.example")
		if err != nil {
			t.Fatal(err)
		}
		to, err := domain.NewDomainResource("alias.example")
		if err != nil {
			t.Fatal(err)
		}
		seen := domain.Sighting{ListID: "example", ComponentID: "web", Resource: to, SourceClass: domain.SourceObserved, SourceID: "dns", SourceRevision: "r1"}
		later := seen
		later.ID = "database-id"
		later.LastSeen = time.Date(2026, 1, 1, 0, 0, 0, 0, time.FixedZone("local", 3600))
		later.SharedNetworkEvidence = domain.SharedNetworkEvidenceTrusted
		plan.Sightings = []domain.Sighting{seen, later}
		relation := domain.Relation{ListID: "example", ComponentID: "web", SourceResource: from, TargetResource: to, RelationType: domain.RelationCNAMETo, SourceID: "dns", SourceRevision: "r1"}
		plan.Relations = []domain.Relation{relation, relation}
		return plan
	}
	plan := fixture()
	const want = "2f286fedfa9afb178a205408fd77baed59bfbdfbeb130684dd663ad38fd31d13"
	if got := SemanticHash(plan, target); got != want {
		t.Errorf("mixed hash = %s", got)
	}
	if !reflect.DeepEqual(plan, fixture()) {
		t.Fatal("hashing mutated the input plan")
	}
	slices.Reverse(plan.Rules)
	plan.Excluded = nil
	plan.Relations = plan.Relations[1:]
	plan.Sightings = plan.Sightings[1:]
	plan.Sightings[0].ID = "other-id"
	plan.Sightings[0].LastSeen = time.Time{}
	if got := SemanticHash(plan, target); got != want {
		t.Errorf("reordered hash = %s", got)
	}
}

func TestBuildPlanHashesTheReturnedPlan(t *testing.T) {
	target := domain.RawJSONTargetDefinition()
	def := domain.ExampleListDefinition()
	cutoff := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	single, err := BuildPlan(def, nil, target, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	combined, err := BuildPlanSet([]ListInput{{Definition: def}}, target, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	want := SemanticHash(single, target)
	if single.SemanticHash != want || combined.SemanticHash != want {
		t.Fatalf("single=%q combined=%q want %q", single.SemanticHash, combined.SemanticHash, want)
	}
}
