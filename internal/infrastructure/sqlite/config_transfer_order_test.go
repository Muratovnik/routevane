package sqlite

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/infrastructure/filesystem"
	"github.com/Muratovnik/routevane/internal/renderers/singbox"
)

func TestConfigTransferPreservesUnrankedCustomListOrderAcrossReopen(t *testing.T) {
	ctx := context.Background()
	newPublication := func(store *Store, root string, entropy io.Reader) *application.PublicationService {
		t.Helper()
		definition := domain.ListDefinition{ID: "example", Title: "Example", CatalogRevision: strings.Repeat("c", 64),
			Components: []domain.ComponentDefinition{{ID: "web", Required: true}},
			Seeds:      []domain.Seed{{Kind: domain.RuleDomainSuffix, Value: "base.example", ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual}}}
		target := domain.TargetDefinition{ID: "singbox", RendererID: singbox.ID, FormatKey: singbox.Version,
			Constraints: domain.TargetConstraints{SupportsDomainExact: true, SupportsDomainSuffix: true}}
		service, err := application.NewPublicationService(application.PublicationConfig{
			Definitions: map[string]domain.ListDefinition{definition.ID: definition},
			Targets:     map[string]domain.TargetDefinition{target.ID: target}, Store: store,
			Files:     filesystem.PublishedStore{DataRoot: root},
			Renderers: application.RendererRegistry{singbox.ID: singbox.Renderer{}},
			Sources:   application.SourceRegistry{domain.SourceDNS: emptyObservationSource{}},
			Clock:     application.ClockFunc(func() time.Time { return time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC) }), Entropy: entropy,
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := service.LoadCustomLists(ctx); err != nil {
			t.Fatal(err)
		}
		if err := service.LoadCategories(ctx); err != nil {
			t.Fatal(err)
		}
		return service
	}
	orderedTitles := func(service *application.PublicationService, profile application.Profile) []string {
		t.Helper()
		titles := map[string]string{}
		for _, list := range service.ListDetails() {
			titles[list.ID] = list.Title
		}
		var result []string
		for _, id := range service.ResolvedLists(profile) {
			result = append(result, titles[id])
		}
		return result
	}
	var ascending, descending []byte
	for i := 1; i <= 32; i++ {
		ascending = append(ascending, bytes.Repeat([]byte{byte(i)}, 8)...)
		descending = append(descending, bytes.Repeat([]byte{byte(240 - i)}, 8)...)
	}
	sourceRoot := newDataRoot(t)
	source, err := Open(ctx, sourceRoot)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	original := newPublication(source, sourceRoot, bytes.NewReader(ascending))
	category, err := original.CreateCategory(ctx, "Live category", []string{"example"})
	if err != nil {
		t.Fatal(err)
	}
	profile, err := original.CreateProfile(ctx, "Sparse order", application.ProfileComposition{Categories: []string{category.ID}})
	if err != nil {
		t.Fatal(err)
	}
	members := []string{"example"}
	want := []string{"Example"}
	for i := 1; i <= 12; i++ {
		title := fmt.Sprintf("List %02d", i)
		list, err := original.CreateCustomList(ctx, title, []string{"shared.example"})
		if err != nil {
			t.Fatal(err)
		}
		members = append(members, list.ID)
		want = append(want, title)
	}
	if _, err := original.UpdateCategory(ctx, category.ID, application.CategoryUpdate{Lists: &members}); err != nil {
		t.Fatal(err)
	}
	if got := orderedTitles(original, profile); !slices.Equal(got, want) {
		t.Fatalf("source order=%v want=%v", got, want)
	}
	payload, err := original.ExportConfigTransfer(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var exported application.ConfigTransferDocument
	if err := json.Unmarshal(payload, &exported); err != nil || exported.Version != "config-transfer-v1.5" {
		t.Fatalf("an older reader could materialize the sparse order: version=%s err=%v", exported.Version, err)
	}
	destinationRoot := newDataRoot(t)
	func() {
		destination, err := Open(ctx, destinationRoot)
		if err != nil {
			t.Fatal(err)
		}
		defer destination.Close()
		imported := newPublication(destination, destinationRoot, bytes.NewReader(descending))
		preview, _, err := imported.PreviewConfigTransfer(payload, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := imported.ApplyConfigTransfer(ctx, preview.Digest, payload, nil); err != nil {
			t.Fatal(err)
		}
	}()
	reopened, err := Open(ctx, destinationRoot)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	imported := newPublication(reopened, destinationRoot, bytes.NewReader(nil))
	var id string
	if err := reopened.db.QueryRow("SELECT id FROM profiles WHERE name='Sparse order'").Scan(&id); err != nil {
		t.Fatal(err)
	}
	if id == profile.ID {
		t.Fatal("profile identity was reused")
	}
	stored, err := reopened.Profile(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(stored.Priority, []string{"example"}) {
		t.Fatalf("materialized priority=%v", stored.Priority)
	}
	if got := orderedTitles(imported, stored); !slices.Equal(got, want) {
		t.Fatalf("unranked list precedence changed after fresh identities and reopen: got=%v want=%v", got, want)
	}
}
