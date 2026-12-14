package application

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/planjson"
	"github.com/Muratovnik/routevane/internal/renderers/amnezia"
	"github.com/Muratovnik/routevane/internal/renderers/keenetic"
	"github.com/Muratovnik/routevane/internal/renderers/keeneticdns"
	"github.com/Muratovnik/routevane/internal/renderers/mikrotik"
	"github.com/Muratovnik/routevane/internal/renderers/openwrtnftset"
	"github.com/Muratovnik/routevane/internal/renderers/rawjson"
	"github.com/Muratovnik/routevane/internal/renderers/singbox"
)

// forecastTestService wires the shape the defect appears in: two lists whose
// planned rules overflow one device and fit another, and one address both
// lists contribute, so the renderer's collapse is visible in the answer.
//
// The bounded target's limit is deliberately small rather than a real device's
// 1024: the arithmetic that matters is projected against maximum, and a test
// that had to plan a thousand rules to show it would be measuring the fixture.
func forecastTestService(t testing.TB, store interface {
	ObservationStore
	PublicationRepository
}, files PublishedArtifacts) *PublicationService {
	t.Helper()
	revision := strings.Repeat("c", 64)
	definitions := map[string]domain.ListDefinition{
		"youtube": {
			ID: "youtube", Title: "YouTube", CatalogRevision: revision,
			Components: []domain.ComponentDefinition{{ID: "web", Required: true}},
			Seeds: []domain.Seed{
				{Kind: domain.RuleIPv4, Value: "192.0.2.1", ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual},
				{Kind: domain.RuleIPv4, Value: "192.0.2.2", ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual},
			},
		},
		"discord": {
			ID: "discord", Title: "Discord", CatalogRevision: revision,
			Components: []domain.ComponentDefinition{{ID: "web", Required: true}},
			Seeds: []domain.Seed{
				{Kind: domain.RuleIPv4, Value: "192.0.2.10", ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual},
			},
		},
	}
	constraints := domain.TargetConstraints{SupportsIPv4: true, SupportsPrefixes: true, MaxArtifactSize: keenetic.MaxArtifactSize}
	bounded := constraints
	bounded.MaxRules = 2
	targets := map[string]domain.TargetDefinition{
		"keenetic":  {ID: "keenetic", FormatKey: keenetic.Version, RendererID: keenetic.ID, Constraints: bounded},
		"unbounded": {ID: "unbounded", FormatKey: keenetic.Version, RendererID: keenetic.ID, Constraints: constraints},
	}
	publication, err := NewPublicationService(PublicationConfig{
		Definitions: definitions,
		Categories:  map[string]domain.CategoryDefinition{"video": {ID: "video", Title: "Видео", Lists: []string{"youtube"}}},
		Targets:     targets,
		Store:       store, Files: files,
		Renderers: RendererRegistry{keenetic.ID: keenetic.Renderer{}},
		Sources:   SourceRegistry{domain.SourceDNS: publicationFakeSource{}},
		Clock:     ClockFunc(func() time.Time { return time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC) }),
	})
	if err != nil {
		t.Fatal(err)
	}
	return publication
}

func forecastFQDNService(t testing.TB, sizes []int, suffix string) (*PublicationService, ProfileComposition) {
	t.Helper()
	store := &publicationFakeStore{observedDomains: map[string][]string{}}
	s := forecastTestService(t, store, &publicationFakeFiles{})
	s.config.Renderers[keeneticdns.ID] = keeneticdns.Renderer{}
	s.config.Targets["keenetic-dns"] = domain.TargetDefinition{
		ID: "keenetic-dns", FormatKey: keeneticdns.Version, RendererID: keeneticdns.ID,
		Constraints: domain.TargetConstraints{
			SupportsDomainSuffix: true, MaxArtifactSize: keeneticdns.MaxArtifactSize,
			MaxRules: keeneticdns.MaxGroups * keeneticdns.MaxEntriesPerGroup,
			MaxLists: keeneticdns.MaxGroups, MaxEntriesPerList: keeneticdns.MaxEntriesPerGroup,
		},
	}
	var composition ProfileComposition
	for i, size := range sizes {
		id := fmt.Sprintf("list-%03d", i)
		def := domain.ListDefinition{
			ID: id, Title: id, CatalogRevision: strings.Repeat("c", 64),
			Components: []domain.ComponentDefinition{{ID: "web", Required: true}},
		}
		for j := range size {
			def.Seeds = append(def.Seeds, domain.Seed{
				Kind: domain.RuleDomainSuffix, Value: fmt.Sprintf("%s-%04d.%s", id, j, suffix),
				ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual,
			})
		}
		s.config.Definitions[id] = def
		composition.Lists = append(composition.Lists, id)
	}
	return s, composition
}

// A legacy profile can carry no stored positions. Both a rename and a
// replacement without explicit priority use canonical order. Only creation
// inherits the library's new preference for the second contributor.
func TestForecastKeepsLegacyEditIndependentOfGlobalPriority(t *testing.T) {
	s := categoryTestService(t)
	store := s.config.Store.(*publicationFakeStore)
	saved := profileWith(nil, []string{"games"}, nil)
	store.profile = saved
	store.observedDomains = map[string][]string{}
	store.globalPriority = []string{"roblox", "discord"}
	for _, tc := range []struct {
		name        string
		id          string
		composition ProfileComposition
		discord     int
	}{
		{"new", "", ProfileComposition{Categories: []string{"games"}}, 0},
		{"rename", saved.ID, ProfileComposition{Categories: []string{"games"}, Priority: []string{}}, 1},
		{"replacement", saved.ID, ProfileComposition{Lists: []string{"discord", "roblox"}}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := s.ForecastCompositionKeeping(t.Context(), ForecastRequest{ProfileID: tc.id, ProfileComposition: tc.composition})
			want := []ListRuleForecast{{ListID: "discord", Rules: tc.discord}, {ListID: "roblox", Rules: 1 - tc.discord}}
			if err != nil || len(got) != 1 || !slices.Equal(got[0].PerList, want) {
				t.Fatalf("forecast=%+v err=%v want=%+v", got, err, want)
			}
			if !reflect.DeepEqual(store.profile, saved) {
				t.Fatalf("forecast wrote the profile: %+v", store.profile)
			}
		})
	}
}

func TestForecastCountsDirectAndIndirectListsOnceAtThePriorityLimit(t *testing.T) {
	s, composition := forecastFQDNService(t, make([]int, 129), "example.test")
	s.config.Categories["members"] = domain.CategoryDefinition{ID: "members", Title: "Members", Lists: []string{composition.Lists[0], "discord", "youtube"}}
	composition.Categories = []string{"members"}
	composition.Exclusions = []string{"discord"}
	_, err := s.ForecastComposition(t.Context(), composition, nil)
	var limit ProfilePriorityLimitError
	if !errors.As(err, &limit) || limit.Projected != 130 || limit.Maximum != 128 {
		t.Fatalf("priority refusal=%v want 130/128", err)
	}
}

func TestForecastRefusesUnrenderableFQDNFilesBelowTheRuleLimit(t *testing.T) {
	sizes := make([]int, keeneticdns.MaxGroups)
	for i := range sizes {
		sizes[i] = 1
	}
	sizes[0] = keeneticdns.MaxEntriesPerGroup + 1
	for _, tc := range []struct {
		name   string
		sizes  []int
		suffix string
		rules  int
	}{
		{"groups", sizes, "example", 428},
		{"bytes", []int{1024}, strings.Repeat(strings.Repeat("a", 63)+".", 3) + "example", 1024},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, composition := forecastFQDNService(t, tc.sizes, tc.suffix)
			target, renderer, err := s.target("keenetic-dns")
			if err != nil {
				t.Fatal(err)
			}
			prepared, _, err := s.prepareProfile(t.Context(), Profile{Lists: composition.Lists}, target, renderer)
			if err != nil {
				t.Fatal(err)
			}
			_, refusal := RenderPreparedOutput(prepared, renderer, "saved-output", "")
			var limit *domain.ArtifactLimitError
			if !errors.As(refusal, &limit) || limit.Kind != tc.name || limit.Projected <= limit.Maximum {
				t.Fatalf("fixture did not exceed the expected format bound: %v", refusal)
			}
			if tc.name == "groups" && (limit.Projected != 129 || limit.Maximum != 128) {
				t.Fatalf("wrong group count: %v", limit)
			}
			answer, err := s.ForecastComposition(t.Context(), composition, []string{target.ID})
			if err != nil {
				t.Fatal(err)
			}
			got := answer[0]
			want := &CapacityLimit{Kind: tc.name, Projected: limit.Projected, Maximum: limit.Maximum}
			if got.Fits || got.ProjectedRules != tc.rules || len(got.IncompleteLists) != 0 || !reflect.DeepEqual(got.CapacityLimit, want) {
				t.Fatalf("forecast fits=%t, rules=%d/%d, incomplete=%v, capacity=%v, render error=%v", got.Fits, got.ProjectedRules, got.MaximumRules, got.IncompleteLists, got.CapacityLimit, refusal)
			}
		})
	}
}

func TestForecastCountsGroupsOnlyAfterPriorityAndSharding(t *testing.T) {
	sizes := make([]int, keeneticdns.MaxGroups)
	for i := range sizes {
		sizes[i] = 1
	}
	sizes[0] = keeneticdns.MaxEntriesPerGroup + 1
	s, composition := forecastFQDNService(t, sizes, "example")
	// One of the 301 entries goes to the second list. The first list now
	// needs just one group and the whole file fits exactly.
	one, two := composition.Lists[0], composition.Lists[1]
	second := s.config.Definitions[two]
	second.Seeds = append(second.Seeds, s.config.Definitions[one].Seeds[0])
	s.config.Definitions[two] = second
	composition.Priority = slices.Clone(composition.Lists)
	composition.Priority[0], composition.Priority[1] = two, one
	answers, err := s.ForecastComposition(t.Context(), composition, []string{"keenetic-dns"})
	if err != nil {
		t.Fatal(err)
	}
	got := answers[0]
	if !got.Fits || got.CapacityLimit != nil || len(got.Overlaps.Items) != 1 || got.PerList[0].Rules != 300 || got.PerList[1].Rules != 2 {
		t.Fatalf("forecast fits=%t, capacity=%v, overlaps=%v, first lists=%v", got.Fits, got.CapacityLimit, got.Overlaps.Items, got.PerList[:2])
	}
}

func TestForecastMatchesExactArtifactByteBoundary(t *testing.T) {
	for _, tc := range []struct {
		target     string
		renderer   Renderer
		suffixOnly bool
	}{
		{"amnezia", amnezia.Renderer{}, false},
		{"mikrotik", mikrotik.Renderer{}, false},
		{"singbox", singbox.Renderer{}, false},
		{"openwrt", openwrtnftset.Renderer{}, true},
		{"keenetic", keenetic.Renderer{}, false},
		{"keenetic-dns", keeneticdns.Renderer{}, true},
		{"diagnostic", rawjson.Renderer{}, true},
	} {
		t.Run(tc.target, func(t *testing.T) {
			s, composition := forecastFQDNService(t, []int{2}, "example")
			if !tc.suffixOnly {
				composition = ProfileComposition{Lists: []string{"youtube", "discord"}}
			}
			target := domain.TargetDefinition{ID: tc.target, RendererID: tc.renderer.ID(), FormatKey: tc.renderer.Version(),
				Constraints: domain.TargetConstraints{SupportsDomainSuffix: tc.suffixOnly, SupportsIPv4: !tc.suffixOnly}}
			s.config.Renderers[tc.renderer.ID()] = tc.renderer
			prepared, _, err := s.prepareProfile(t.Context(), Profile{Lists: composition.Lists}, target, tc.renderer)
			if err != nil {
				t.Fatal(err)
			}
			payload, err := RenderPrepared(prepared, tc.renderer)
			if err != nil {
				t.Fatal(err)
			}
			for _, maximum := range []int{len(payload), len(payload) - 1} {
				target.Constraints.MaxArtifactSize = maximum
				s.config.Targets[target.ID] = target
				answers, err := s.ForecastComposition(t.Context(), composition, []string{target.ID})
				if err != nil {
					t.Fatal(err)
				}
				got := answers[0]
				var want *CapacityLimit
				if maximum < len(payload) {
					want = &CapacityLimit{Kind: domain.ArtifactBytes, Projected: len(payload), Maximum: maximum}
				}
				if got.Fits != (want == nil) || !reflect.DeepEqual(got.CapacityLimit, want) {
					t.Fatalf("%d-byte file at limit %d: forecast=%#v", len(payload), maximum, got)
				}
			}
		})
	}
}

// An address-only format can be tiny even though its diagnostic snapshot
// includes every unsupported name in each mixed list.
func TestForecastChecksThePublicationSnapshotIndependentlyOfFileSize(t *testing.T) {
	s := forecastTestService(t, &publicationFakeStore{observedDomains: map[string][]string{}}, &publicationFakeFiles{})
	target := s.config.Targets["keenetic"]
	target.Constraints.MaxRules = keenetic.MaxLines
	s.config.Targets[target.ID] = target
	var lists []string
	for i := range 12 {
		id := fmt.Sprintf("custom-%016x", i)
		values := []string{fmt.Sprintf("192.0.2.%d", i*2+1)}
		for j := range MaxCustomListEntries - 1 {
			values = append(values, fmt.Sprintf("site-%02d-%04d.example", i, j))
		}
		s.config.Definitions[id] = customListDefinition(CustomList{ID: id, Title: "Mixed", Domains: values}, strings.Repeat("c", 64))
		lists = append(lists, id)
	}
	for _, count := range []int{10, 12} {
		composition := ProfileComposition{Lists: lists[:count]}
		if count == 12 {
			// A stored override includes the profile identity in its provenance.
			composition.ListDomains = map[string][]string{lists[0]: {"overridden.example"}}
		}
		profile := Profile{ID: strings.Repeat("b", 32), Lists: composition.Lists, ListDomains: composition.ListDomains}
		prepared, _, err := s.prepareProfile(t.Context(), profile, target, keenetic.Renderer{})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := RenderPrepared(prepared, keenetic.Renderer{}); err != nil {
			t.Fatalf("the file itself must fit: %v", err)
		}
		snapshot, err := planjson.Encode(prepared.Plan)
		if err != nil {
			t.Fatal(err)
		}
		fits := planjson.Validate(snapshot) == nil
		if fits != (count == 10) {
			t.Fatalf("%d-list fixture has the wrong snapshot size: %d bytes", count, len(snapshot))
		}
		answers, err := s.ForecastComposition(t.Context(), composition, []string{target.ID})
		if err != nil {
			t.Fatal(err)
		}
		got := answers[0]
		var want *CapacityLimit
		if !fits {
			want = &CapacityLimit{Kind: "snapshot_bytes", Projected: len(snapshot), Maximum: planjson.MaxBytes}
		}
		if got.Fits != fits || got.ProjectedRules != count || !reflect.DeepEqual(got.CapacityLimit, want) {
			t.Fatalf("%d lists: forecast fits=%t, rules=%d, capacity=%v, want %v", count, got.Fits, got.ProjectedRules, got.CapacityLimit, want)
		}
	}
}

func BenchmarkFQDNPreparation(b *testing.B) {
	s, composition := forecastFQDNService(b, []int{256, 256, 256, 256}, "example")
	target, renderer, err := s.target("keenetic-dns")
	if err != nil {
		b.Fatal(err)
	}
	b.Run("profile", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, _, err := s.prepareProfile(b.Context(), Profile{Lists: composition.Lists}, target, renderer); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("forecast", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			answer, err := s.ForecastComposition(b.Context(), composition, []string{target.ID})
			if err != nil || len(answer) != 1 || !answer[0].Fits || answer[0].ProjectedRules != 1024 {
				b.Fatalf("forecast=%v, err=%v", answer, err)
			}
		}
	})
}

// The forecast answers an overflowing pair with the real numbers instead of the
// refusal a build would raise. That is the whole point: the product knows both
// counts before the profile exists, and a screen that only learned "it failed"
// would still be sending the operator to the first build to find out.
func TestForecastAnswersAnOverflowingTargetWithItsNumbers(t *testing.T) {
	publication := forecastTestService(t, &publicationFakeStore{}, &publicationFakeFiles{})
	forecasts, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"youtube", "discord"}}, []string{"keenetic"})
	if err != nil {
		t.Fatal(err)
	}
	if len(forecasts) != 1 {
		t.Fatalf("forecasts = %#v", forecasts)
	}
	got := forecasts[0]
	if got.TargetID != "keenetic" || got.MaximumRules != 2 || got.Fits {
		t.Fatalf("forecast = %#v", got)
	}
	// Four canonical BAT lines: three distinct seeded addresses plus the one
	// observed address. Both lists observe it, so it is one line.
	if got.ProjectedRules != 4 {
		t.Fatalf("projected = %d, want the renderer's own count of 4", got.ProjectedRules)
	}
	wantPerList := []ListRuleForecast{{ListID: "discord", Rules: 1}, {ListID: "youtube", Rules: 3}}
	if !reflect.DeepEqual(got.PerList, wantPerList) {
		t.Fatalf("per list = %#v, want %#v", got.PerList, wantPerList)
	}
	// Category-first priority assigns the shared address to YouTube before projection; the
	// per-list shares now describe the same finished plan the device receives.
	sum := 0
	for _, share := range got.PerList {
		sum += share.Rules
	}
	if sum != 4 || sum != got.ProjectedRules {
		t.Fatalf("per list sum = %d, projected = %d", sum, got.ProjectedRules)
	}
}

// A target that declares no rule bound always fits, and it must not be reported
// as fitting inside a maximum of zero — a screen that read a limit there would
// invent one the device never stated.
func TestForecastReportsAnUnlimitedTargetAsFitting(t *testing.T) {
	publication := forecastTestService(t, &publicationFakeStore{}, &publicationFakeFiles{})
	forecasts, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"youtube", "discord"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// An empty target set asks about the whole catalog, in a stable order.
	if len(forecasts) != 2 || forecasts[0].TargetID != "keenetic" || forecasts[1].TargetID != "unbounded" {
		t.Fatalf("forecasts = %#v", forecasts)
	}
	unbounded := forecasts[1]
	if unbounded.MaximumRules != 0 || !unbounded.Fits || unbounded.ProjectedRules != 4 {
		t.Fatalf("unbounded forecast = %#v", unbounded)
	}
	// The same composition on the same catalog projects the same count on both
	// devices; only the verdict differs, because only the bound differs.
	if forecasts[0].ProjectedRules != unbounded.ProjectedRules || forecasts[0].Fits {
		t.Fatalf("bounded = %#v unbounded = %#v", forecasts[0], unbounded)
	}
}

// A category reference is resolved before the forecast plans, so a screen
// forecasts the collection the operator picked rather than the ids they typed.
func TestForecastResolvesCategoriesAndExclusionsBeforePlanning(t *testing.T) {
	publication := forecastTestService(t, &publicationFakeStore{}, &publicationFakeFiles{})
	forecasts, err := publication.ForecastComposition(context.Background(), ProfileComposition{Categories: []string{"video"}}, []string{"unbounded"})
	if err != nil {
		t.Fatal(err)
	}
	want := []ListRuleForecast{{ListID: "youtube", Rules: 3}}
	if len(forecasts) != 1 || !reflect.DeepEqual(forecasts[0].PerList, want) || forecasts[0].ProjectedRules != 3 {
		t.Fatalf("forecast = %#v", forecasts[0])
	}
	// Excluding the category's only member leaves nothing to forecast. An empty
	// answer would read as "nothing to worry about" for a profile that cannot be
	// created at all, so it is refused with the same words creation uses.
	if _, err := publication.ForecastComposition(context.Background(), ProfileComposition{Categories: []string{"video"}, Exclusions: []string{"youtube"}}, nil); err == nil {
		t.Fatal("a composition resolving to no lists was forecast rather than refused")
	}
	if _, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"absent"}}, nil); err == nil {
		t.Fatal("an unknown list was forecast rather than refused")
	}
	if _, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"youtube"}}, []string{"absent-device"}); err == nil {
		t.Fatal("an unknown target was forecast rather than refused")
	}
}

// forecastGuardStore fails the forecast the moment it writes. Every read stays
// the real fake's, because the forecast must plan from the same snapshots a
// build reads; every write records its name and refuses, so a persisted
// forecast shows up as a named write rather than as a stray row.
type forecastGuardStore struct {
	*publicationFakeStore
	writes []string
}

func (s *forecastGuardStore) refuse(name string) error {
	s.writes = append(s.writes, name)
	return fmt.Errorf("a read-only forecast wrote through %s", name)
}

func (s *forecastGuardStore) Publish(context.Context, PublicationCandidate) (Output, PlanSnapshotRecord, ArtifactBuildRecord, error) {
	return Output{}, PlanSnapshotRecord{}, ArtifactBuildRecord{}, s.refuse("Publish")
}
func (s *forecastGuardStore) RecordOutputAttempt(context.Context, OutputAttempt) error {
	return s.refuse("RecordOutputAttempt")
}

// ApplySuccess is the write a refresh performs: a cycle carries the effective
// format with it, and a forecast that ran one would rewrite what the next
// build reads back.
func (s *forecastGuardStore) ApplySuccess(context.Context, SuccessCycle) error {
	return s.refuse("ApplySuccess")
}
func (s *forecastGuardStore) RecordFailure(context.Context, FailureCycle) error {
	return s.refuse("RecordFailure")
}
func (s *forecastGuardStore) CreateProfile(context.Context, Profile) error {
	return s.refuse("CreateList")
}
func (s *forecastGuardStore) UpdateProfile(context.Context, Profile) error {
	return s.refuse("UpdateList")
}
func (s *forecastGuardStore) CreateOutput(context.Context, NewOutput) error {
	return s.refuse("CreateOutput")
}
func (s *forecastGuardStore) CreateSubscription(context.Context, string, string, [32]byte, time.Time) error {
	return s.refuse("CreateSubscription")
}
func (s *forecastGuardStore) PutSetting(context.Context, string, string, time.Time) error {
	return s.refuse("PutSetting")
}

// The forecast is a read. It answers before the operator has committed to
// anything, so it must leave no profile, output, attempt, artifact, or
// effective format behind — including on the overflowing pair, where the equivalent build would
// record a failed attempt.
func TestForecastWritesNothing(t *testing.T) {
	store := &forecastGuardStore{publicationFakeStore: &publicationFakeStore{}}
	files := &publicationFakeFiles{}
	publication := forecastTestService(t, store, files)
	if _, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"youtube", "discord"}}, nil); err != nil {
		t.Fatal(err)
	}
	if len(store.writes) != 0 {
		t.Fatalf("the forecast wrote through %v", store.writes)
	}
	if files.puts != 0 {
		t.Fatalf("the forecast stored %d artifact(s)", files.puts)
	}
	if len(store.attempts) != 0 || len(store.published) != 0 || store.profile.ID != "" || store.output.ID != "" {
		t.Fatalf("the forecast left state behind: %#v", store.publicationFakeStore)
	}
	// A refused forecast writes nothing either: the build path records a failed
	// attempt against an output, and a preview has no output to record against.
	if _, err := publication.ForecastComposition(context.Background(), ProfileComposition{Lists: []string{"absent"}}, nil); err == nil {
		t.Fatal("expected the refusal")
	}
	if len(store.writes) != 0 || len(store.attempts) != 0 {
		t.Fatalf("a refused forecast wrote through %v / %#v", store.writes, store.attempts)
	}
}

func TestForecastOverlapUsesOnlyThePreparedCutoffAndDistinctLists(t *testing.T) {
	store := &forecastGuardStore{publicationFakeStore: &publicationFakeStore{}}
	files := &publicationFakeFiles{}
	publication := forecastTestService(t, store, files)
	publication.config.Categories["other"] = domain.CategoryDefinition{ID: "other", Lists: []string{"youtube"}}
	ctx := context.Background()
	read := func(composition ProfileComposition) CompositionForecast {
		t.Helper()
		result, err := publication.ForecastComposition(ctx, composition, []string{"unbounded"})
		if err != nil {
			t.Fatal(err)
		}
		return result[0]
	}
	a := read(ProfileComposition{Lists: []string{"youtube"}})
	b := read(ProfileComposition{Lists: []string{"discord"}})
	ab := read(ProfileComposition{Lists: []string{"youtube", "discord"}, Categories: []string{"video", "other"}})
	if len(a.Overlaps.Items) != 0 || len(b.Overlaps.Items) != 0 || ab.Overlaps.Truncated || len(ab.Overlaps.Items) != 1 {
		t.Fatalf("a=%#v b=%#v ab=%#v", a, b, ab)
	}
	item := ab.Overlaps.Items[0]
	if item.Kind != "duplicate" || item.Entry.Value != "198.51.100.8" || !slices.Equal(item.Entry.Lists, []string{"discord", "youtube"}) {
		t.Fatalf("overlap=%#v", item)
	}
	if !reflect.DeepEqual(a, read(ProfileComposition{Lists: []string{"youtube"}})) || !reflect.DeepEqual(b, read(ProfileComposition{Lists: []string{"discord"}})) {
		t.Fatal("combined preview changed an individual list")
	}
	if got := read(ProfileComposition{Categories: []string{"video", "other"}}); len(got.Overlaps.Items) != 0 {
		t.Fatal("one list selected through two categories overlaps itself")
	}
	cutoff := publication.config.Clock.Now().Add(2 * time.Hour)
	publication.config.Clock = ClockFunc(func() time.Time { return cutoff })
	expired := read(ProfileComposition{Lists: []string{"youtube", "discord"}})
	if len(expired.Overlaps.Items) != 0 || expired.ProjectedRules != 3 {
		t.Fatalf("expired evidence entered overlap/projection: %#v", expired)
	}
	if len(store.writes) != 0 || files.puts != 0 {
		t.Fatal("overlap preview wrote state or artifacts")
	}
}

// An unread or unsupported member must not blank a complete format or the
// overlap facts available for other members. Publication still refuses it.
func TestForecastRetainsKnownListsWithoutClaimingPartialCompositionFits(t *testing.T) {
	store := &forecastGuardStore{publicationFakeStore: &publicationFakeStore{}}
	publication := forecastTestService(t, store, &publicationFakeFiles{})
	missing := publication.config.Definitions["discord"]
	missing.ID = "missing"
	missing.Components = append(missing.Components, domain.ComponentDefinition{ID: "required", Required: true})
	publication.config.Definitions[missing.ID] = missing
	ctx := context.Background()
	composition := ProfileComposition{Lists: []string{"youtube", "discord", "missing"}, Priority: []string{"youtube", "discord", "missing"}}
	answer, err := publication.ForecastComposition(ctx, composition, []string{"unbounded"})
	if err != nil {
		t.Fatal(err)
	}
	got := answer[0]
	if got.Fits || !slices.Equal(got.IncompleteLists, []string{"missing"}) || got.ProjectedRules != 4 || len(got.PerList) != 2 || len(got.Overlaps.Items) != 1 {
		t.Fatalf("partial forecast lost known rules/overlaps or claimed completeness: %#v", got)
	}
	target, renderer, _ := publication.target("unbounded")
	_, _, err = publication.prepareProfile(ctx, Profile{Lists: composition.Lists}, target, renderer)
	if !errors.Is(err, ErrPartialCoverage) {
		t.Fatalf("publication accepted incomplete coverage: %v", err)
	}
	if len(store.writes) != 0 {
		t.Fatalf("preview wrote: %v", store.writes)
	}
	// The IP-only target has no usable rules when IPv4 is unsupported. Its
	// failure cannot remove the other target's complete result.
	unsupported := publication.config.Targets["keenetic"]
	unsupported.Constraints.SupportsIPv4 = false
	publication.config.Targets["keenetic"] = unsupported
	answer, err = publication.ForecastComposition(ctx, ProfileComposition{Lists: []string{"youtube", "discord"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(answer) != 2 || len(answer[0].IncompleteLists) != 2 || answer[0].Fits || !answer[1].Fits || answer[1].ProjectedRules != 4 {
		t.Fatalf("one unavailable format erased another: %#v", answer)
	}
}

func TestForecastProjectionCountsEmptyAndOverflowWithoutAllowingInvalidArtifacts(t *testing.T) {
	for _, tc := range []struct {
		name       string
		renderer   Renderer
		limit      int
		domainOnly bool
	}{
		{"amnezia", amnezia.Renderer{}, amnezia.MaxEntries, false},
		{"mikrotik", mikrotik.Renderer{}, mikrotik.MaxLines, false},
		{"singbox", singbox.Renderer{}, singbox.MaxEntries, false},
		{"openwrt", openwrtnftset.Renderer{}, openwrtnftset.MaxLines, true},
		{"keenetic", keenetic.Renderer{}, 0, false},
		{"keenetic-dns", keeneticdns.Renderer{}, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			empty := domain.RoutingPlan{}
			if count, err := tc.renderer.ProjectedRuleCount(empty); err != nil || count != 0 {
				t.Fatalf("zero count = %d, %v", count, err)
			}
			if _, err := tc.renderer.Render(empty); err == nil {
				t.Fatal("empty artifact accepted")
			}
			if tc.limit == 0 {
				return
			}
			plan := domain.RoutingPlan{}
			for i := 0; i <= tc.limit; i++ {
				var rule domain.RouteRule
				var err error
				if tc.domainOnly {
					rule, err = domain.NewDomainRule(domain.RuleDomainSuffix, fmt.Sprintf("host%d.example.com", i), "example", "web", domain.SourceManual, nil, nil)
				} else {
					rule, err = domain.NewAddrRule(netip.AddrFrom4([4]byte{198, 18, byte(i / 256), byte(i % 256)}), "example", "web", domain.SourceManual, nil, nil)
				}
				if err != nil {
					t.Fatal(err)
				}
				plan.Rules = append(plan.Rules, rule)
			}
			if count, err := tc.renderer.ProjectedRuleCount(plan); err != nil || count != tc.limit+1 {
				t.Fatalf("overflow count = %d, %v", count, err)
			}
			if _, err := tc.renderer.Render(plan); err == nil {
				t.Fatal("oversized artifact accepted")
			}
		})
	}
}
