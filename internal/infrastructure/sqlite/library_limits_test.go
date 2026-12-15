package sqlite

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
)

func seedLibraryRows(t *testing.T, store *Store, query string, count int) {
	t.Helper()
	if _, err := store.db.ExecContext(context.Background(), query, count); err != nil {
		t.Fatal(err)
	}
}

const seedVerdicts = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO list_domain_verdicts(list_id,domain,verdict)
SELECT printf('list-%03d',i/2048),printf('v-%05d.example',i),'include' FROM n`

func requireLibraryCapacity(t *testing.T, err error, resource string, projected, maximum int) {
	t.Helper()
	var limit application.LibraryCapacityError
	if !errors.As(err, &limit) || limit.Resource != resource || limit.Projected != projected || limit.Maximum != maximum {
		t.Fatalf("capacity error = %#v, want %s %d/%d", err, resource, projected, maximum)
	}
}

func TestLibraryVerdictCapacityRollsBackTheWholeBatch(t *testing.T) {
	ctx := context.Background()
	root := newDataRoot(t)
	store, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	seedLibraryRows(t, store, seedVerdicts, verdictLimit)
	if err := store.SetDomainVerdicts(ctx, "list-000", []string{"v-00000.example"}, application.DomainVerdictExclude); err != nil {
		t.Fatalf("replacement at capacity: %v", err)
	}
	// This batch would first alter a saved decision, then exceed the global
	// bound in another list. Neither change may survive its refusal.
	if err := store.SetDomainVerdicts(ctx, "list-000", []string{"v-00001.example"}, application.DomainVerdictAuto); err != nil {
		t.Fatal(err)
	}
	if err := store.SetDomainVerdicts(ctx, "list-008", []string{"existing.example"}, application.DomainVerdictExclude); err != nil {
		t.Fatal(err)
	}
	err = store.SetDomainVerdicts(ctx, "list-008", []string{"existing.example", "new.example"}, application.DomainVerdictInclude)
	requireLibraryCapacity(t, err, "verdicts", verdictLimit+1, verdictLimit)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	tunings, err := reopened.ListTunings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, tuning := range tunings {
		total += len(tuning.Includes) + len(tuning.Excludes)
	}
	if total != verdictLimit || len(tunings["list-008"].Includes) != 0 || fmt.Sprint(tunings["list-008"].Excludes) != "[existing.example]" {
		t.Fatalf("refused batch changed saved choices: total=%d, last=%#v", total, tunings["list-008"])
	}
	if fmt.Sprint(tunings["list-000"].Excludes) != "[v-00000.example]" {
		t.Fatal("replacement at capacity did not survive restart")
	}
}

func TestLibraryVerdictCapacityAlsoBoundsOneList(t *testing.T) {
	store := categoryTestStore(t)
	seedLibraryRows(t, store, seedVerdicts, application.ListVerdictLimit)
	err := store.SetDomainVerdicts(context.Background(), "list-000", []string{"v-00000.example", "new.example"}, application.DomainVerdictExclude)
	requireLibraryCapacity(t, err, "list_verdicts", application.ListVerdictLimit+1, application.ListVerdictLimit)
	tunings, err := store.ListTunings(context.Background())
	if err != nil || len(tunings["list-000"].Includes) != application.ListVerdictLimit || len(tunings["list-000"].Excludes) != 0 {
		t.Fatalf("per-list refusal was not atomic: %v", err)
	}
}

func TestLibraryMembershipCapacityPreservesTitleAndMembership(t *testing.T) {
	store := categoryTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	category := application.CustomCategory{ID: "custom-0000000000000001", Title: "Original", CreatedAt: now, UpdatedAt: now}
	member := application.CategoryMembership{CategoryID: category.ID, ListID: "original", State: application.MembershipAdded, UpdatedAt: now}
	if err := store.CreateCustomCategory(ctx, category, []application.CategoryMembership{member}); err != nil {
		t.Fatal(err)
	}
	seedLibraryRows(t, store, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO category_memberships(category_id,list_id,state,updated_at_ns)
SELECT printf('category-%03d',i/128),printf('list-%03d',i%128),'added',1 FROM n`, categoryMembershipLimit-1)
	added := member
	added.ListID = "new"
	err := store.UpdateCategory(ctx, application.CategoryWrite{CategoryID: category.ID, Title: "Changed", Memberships: []application.CategoryMembership{member, added}, ReplaceMemberships: true, UpdatedAt: now.Add(time.Hour)})
	requireLibraryCapacity(t, err, "memberships", categoryMembershipLimit+1, categoryMembershipLimit)
	other := category
	other.ID = "custom-0000000000000002"
	added.CategoryID = other.ID
	err = store.CreateCustomCategory(ctx, other, []application.CategoryMembership{added})
	requireLibraryCapacity(t, err, "memberships", categoryMembershipLimit+1, categoryMembershipLimit)
	overlay, err := store.CategoryOverlay(ctx)
	if err != nil || len(overlay.Categories) != 1 || overlay.Categories[0].Title != "Original" || len(overlay.Memberships) != categoryMembershipLimit {
		t.Fatalf("refusal changed category or made it unreadable: %v, categories=%#v, rows=%d", err, overlay.Categories, len(overlay.Memberships))
	}
	added.CategoryID = category.ID
	if err := store.UpdateCategory(ctx, application.CategoryWrite{CategoryID: category.ID, Title: "Changed", Memberships: []application.CategoryMembership{added}, ReplaceMemberships: true, UpdatedAt: now.Add(time.Hour)}); err != nil {
		t.Fatalf("replacement at capacity: %v", err)
	}
}

func TestLibraryTuningsNeverReturnTruncatedRegistries(t *testing.T) {
	cases := []struct {
		name  string
		count int
		seed  string
	}{
		{"verdicts", verdictLimit + 1, seedVerdicts},
		{"custom sources", tuningLimit + 1, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO custom_sources(id,list_id,url,format,created_at_ns,updated_at_ns)
SELECT printf('feed-%016x',i),'example','https://example.invalid/feed','text',1,1 FROM n`},
		{"disabled sources", disabledSourceLimit + 1, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO list_disabled_sources(list_id,source_id)
SELECT printf('list-%04d',i/128),printf('source-%03d',i%128) FROM n`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := categoryTestStore(t)
			seedLibraryRows(t, store, tc.seed, tc.count)
			if got, err := store.ListTunings(context.Background()); err == nil || got != nil {
				t.Fatalf("oversized %s returned a partial registry: %v", tc.name, err)
			}
		})
	}
}

func TestLibraryDisabledSourcesSurviveTheFormerReadBoundary(t *testing.T) {
	ctx := context.Background()
	root := newDataRoot(t)
	store, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	seedLibraryRows(t, store, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO list_disabled_sources(list_id,source_id)
SELECT printf('list-%04d',i/128),printf('source-%03d',i%128) FROM n`, disabledSourceLimit)
	if err := store.SetSourceDisabled(ctx, "list-0000", "source-000", true); err != nil {
		t.Fatalf("restating an existing choice at capacity: %v", err)
	}
	err = store.SetSourceDisabled(ctx, "overflow", "source", true)
	requireLibraryCapacity(t, err, "disabled_sources", disabledSourceLimit+1, disabledSourceLimit)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	tunings, err := reopened.ListTunings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, tuning := range tunings {
		total += len(tuning.DisabledSources)
	}
	if total != disabledSourceLimit || len(tunings["list-1000"].DisabledSources) != 64 || len(tunings["overflow"].DisabledSources) != 0 {
		t.Fatalf("saved source choices changed across restart: %d", total)
	}
}

func TestLibraryRemovalCapacityRollsBackOwnedRows(t *testing.T) {
	store := categoryTestStore(t)
	ctx := context.Background()
	seedLibraryRows(t, store, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO catalog_removals(kind,id,removed_at)
SELECT 'list',printf('gone-%04d',i),'2026-12-15T00:00:00Z' FROM n`, catalogRemovalLimit)
	if err := store.SetDomainVerdicts(ctx, "kept", []string{"blocked.example"}, application.DomainVerdictExclude); err != nil {
		t.Fatal(err)
	}
	err := store.RemoveFromLibrary(ctx, application.LibraryRemoval{Kind: application.RemovalList, ID: "kept", RemovedAt: time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)})
	requireLibraryCapacity(t, err, "removals", catalogRemovalLimit+1, catalogRemovalLimit)
	tunings, err := store.ListTunings(ctx)
	if err != nil || fmt.Sprint(tunings["kept"].Excludes) != "[blocked.example]" {
		t.Fatalf("refused removal erased an owned choice: %v", err)
	}
	overlay, err := store.CategoryOverlay(ctx)
	if err != nil || len(overlay.Removals) != catalogRemovalLimit {
		t.Fatalf("refused removal changed tombstones: %d, %v", len(overlay.Removals), err)
	}
}
