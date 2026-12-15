package sqlite

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/infrastructure/filesystem"
	"github.com/Muratovnik/routevane/internal/renderers/singbox"
)

func capacityTransferPublication(t *testing.T, root string) (*Store, *application.PublicationService, []string) {
	t.Helper()
	ctx := context.Background()
	store, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	definitions := map[string]domain.ListDefinition{}
	ids := make([]string, 128)
	for i := range ids {
		id := fmt.Sprintf("list-%03d", i)
		ids[i] = id
		definition := domain.ListDefinition{ID: id, Title: id, CatalogRevision: strings.Repeat("c", 64),
			Components: []domain.ComponentDefinition{{ID: "web", Required: true}},
			Seeds:      []domain.Seed{{Kind: domain.RuleDomainSuffix, Value: "base.example", ComponentID: "web", SourceID: "manual:seed", SourceClass: domain.SourceManual}}}
		for source := range 65 {
			definition.Sources = append(definition.Sources, domain.SourceDefinition{ID: fmt.Sprintf("dns-%03d", source), Type: domain.SourceDNS, ComponentID: "web", Names: []string{"source.example"}, Revision: "v1"})
		}
		definitions[id] = definition
	}
	target := domain.TargetDefinition{ID: "singbox", RendererID: singbox.ID, FormatKey: singbox.Version,
		Constraints: domain.TargetConstraints{SupportsDomainExact: true, SupportsDomainSuffix: true}}
	service, err := application.NewPublicationService(application.PublicationConfig{
		Definitions: definitions, Targets: map[string]domain.TargetDefinition{target.ID: target}, Store: store,
		Files: filesystem.PublishedStore{DataRoot: root}, Renderers: application.RendererRegistry{singbox.ID: singbox.Renderer{}},
		Sources: application.SourceRegistry{domain.SourceDNS: emptyObservationSource{}},
		Clock:   application.ClockFunc(func() time.Time { return time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC) }),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, load := range []func(context.Context) error{service.LoadCustomLists, service.LoadListTuning, service.LoadCategories} {
		if err := load(ctx); err != nil {
			t.Fatal(err)
		}
	}
	return store, service, ids
}

func TestConfigTransferLibraryBudgetsSurviveApplyAndReopen(t *testing.T) {
	for _, scenario := range []string{"mixed full registries", "65 sources in one list", "legacy 2049 disabled sources", "legacy 2048 disabled sources"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := context.Background()
			origin, service, ids := capacityTransferPublication(t, newDataRoot(t))
			priority := append([]string{}, ids...)
			slices.Reverse(priority)
			if err := service.SetDefaultPriority(ctx, priority); err != nil {
				t.Fatal(err)
			}
			wantMemberships, wantVerdicts, wantDisabled := 0, 0, 0
			wantVersion := "config-transfer-v1.5"
			switch scenario {
			case "mixed full registries":
				for i := range 128 {
					if _, err := service.CreateCategory(ctx, fmt.Sprintf("Category %03d", i), ids); err != nil {
						t.Fatal(err)
					}
				}
				for list := range 8 {
					for batch := range 2 {
						values := make([]string, 1024)
						for i := range values {
							values[i] = fmt.Sprintf("value-%04d.example", batch*1024+i)
						}
						if err := service.SetListValues(ctx, ids[list], values, application.DomainVerdictExclude); err != nil {
							t.Fatal(err)
						}
					}
				}
				wantMemberships, wantVerdicts = 16384, 16384
			case "65 sources in one list":
				for i := range 65 {
					if err := service.SetListSourceEnabled(ctx, ids[0], fmt.Sprintf("dns-%03d", i), false); err != nil {
						t.Fatal(err)
					}
				}
				wantDisabled = 65
			case "legacy 2049 disabled sources", "legacy 2048 disabled sources":
				wantDisabled = 2049
				if scenario == "legacy 2048 disabled sources" {
					wantVersion, wantDisabled = "config-transfer-v1.4", 2048
				}
				// Seed a previously accepted v1.4 library through the real store,
				// then hydrate the same application path startup uses.
				seedLibraryRows(t, origin, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO list_disabled_sources(list_id,source_id)
SELECT printf('list-%03d',i/64),printf('dns-%03d',i%64) FROM n`, wantDisabled)
				if err := service.LoadListTuning(ctx); err != nil {
					t.Fatal(err)
				}
			}
			payload, err := service.ExportConfigTransfer(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var document application.ConfigTransferDocument
			if err := json.Unmarshal(payload, &document); err != nil {
				t.Fatal(err)
			}
			if document.Version != wantVersion {
				t.Fatalf("wire version = %s, want %s", document.Version, wantVersion)
			}
			if wantVersion == "config-transfer-v1.5" && scenario != "legacy 2049 disabled sources" {
				legacy := document
				legacy.Version = "config-transfer-v1.4"
				data, err := json.Marshal(legacy)
				if err != nil {
					t.Fatal(err)
				}
				_, _, err = service.PreviewConfigTransfer(data, nil)
				var refused application.TransferError
				if !errors.As(err, &refused) || refused.Code != "config_transfer_limit_exceeded" {
					t.Fatalf("old wire bound was silently expanded: %v", err)
				}
			}
			if scenario == "legacy 2049 disabled sources" {
				// Read a formerly accepted file completely, but never issue that
				// version to a reader that would silently reactivate its tail.
				document.Version = "config-transfer-v1.4"
				payload, err = json.Marshal(document)
				if err != nil {
					t.Fatal(err)
				}
			}
			if scenario == "mixed full registries" {
				tooMany := document
				tooMany.Tunings = append(append([]application.TransferTuning{}, document.Tunings...), application.TransferTuning{ListRef: ids[8], Includes: []string{"overflow.example"}})
				data, err := json.Marshal(tooMany)
				if err != nil {
					t.Fatal(err)
				}
				_, _, err = service.PreviewConfigTransfer(data, nil)
				var refused application.TransferError
				if !errors.As(err, &refused) || refused.Code != "config_transfer_limit_exceeded" {
					t.Fatalf("v1.5 accepted more than the verdict registry can load: %v", err)
				}
			}
			destinationRoot := newDataRoot(t)
			destination, imported, _ := capacityTransferPublication(t, destinationRoot)
			preview, _, err := imported.PreviewConfigTransfer(payload, nil)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := imported.ApplyConfigTransfer(ctx, preview.Digest, payload, nil); err != nil {
				t.Fatal(err)
			}
			if err := destination.Close(); err != nil {
				t.Fatal(err)
			}
			reopened, imported, _ := capacityTransferPublication(t, destinationRoot)
			tunings, err := reopened.ListTunings(ctx)
			if err != nil {
				t.Fatal(err)
			}
			verdicts, disabled := 0, 0
			for _, tuning := range tunings {
				verdicts += len(tuning.Includes) + len(tuning.Excludes)
				disabled += len(tuning.DisabledSources)
			}
			overlay, err := reopened.CategoryOverlay(ctx)
			if err != nil || len(overlay.Memberships) != wantMemberships || verdicts != wantVerdicts || disabled != wantDisabled {
				t.Fatalf("reopened transfer changed library choices: memberships=%d verdicts=%d disabled=%d err=%v", len(overlay.Memberships), verdicts, disabled, err)
			}
			gotPriority, err := imported.DefaultPriority(ctx)
			if err != nil || !slices.Equal(gotPriority, priority) {
				t.Fatalf("wire version lost default order: %v, %v", gotPriority, err)
			}
			result, err := imported.ExportConfigTransfer(ctx)
			if err != nil {
				t.Fatalf("reopened transfer cannot export again: %v", err)
			}
			if err := json.Unmarshal(result, &document); err != nil || document.Version != wantVersion {
				t.Fatalf("re-export selected an unsafe wire version: %s, %v", document.Version, err)
			}
		})
	}
}

func TestConfigTransferRetainsLegacyRemovalsPast1024(t *testing.T) {
	ctx := context.Background()
	definitions := map[string]domain.ListDefinition{}
	for i := range 1000 {
		id := fmt.Sprintf("list-%03d", i)
		definitions[id] = domain.ListDefinition{ID: id, Title: id, CatalogRevision: strings.Repeat("c", 64), Components: []domain.ComponentDefinition{{ID: "web", Required: true}}}
	}
	categories := map[string]domain.CategoryDefinition{}
	for i := range 25 {
		id := fmt.Sprintf("category-%03d", i)
		categories[id] = domain.CategoryDefinition{ID: id, Title: id, Lists: []string{"list-000"}}
	}
	open := func(root string) (*Store, *application.PublicationService) {
		t.Helper()
		store, err := Open(ctx, root)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = store.Close() })
		target := domain.TargetDefinition{ID: "singbox", RendererID: singbox.ID, FormatKey: singbox.Version, Constraints: domain.TargetConstraints{SupportsDomainExact: true, SupportsDomainSuffix: true}}
		service, err := application.NewPublicationService(application.PublicationConfig{
			Definitions: definitions, Categories: categories, Targets: map[string]domain.TargetDefinition{target.ID: target},
			Store: store, Files: filesystem.PublishedStore{DataRoot: root}, Renderers: application.RendererRegistry{singbox.ID: singbox.Renderer{}},
			Sources: application.SourceRegistry{domain.SourceDNS: emptyObservationSource{}},
			Clock:   application.ClockFunc(func() time.Time { return time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC) }),
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := service.LoadCategories(ctx); err != nil {
			t.Fatal(err)
		}
		return store, service
	}
	store, service := open(newDataRoot(t))
	seedLibraryRows(t, store, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
INSERT INTO catalog_removals(kind,id,removed_at)
SELECT CASE WHEN i<1000 THEN 'list' ELSE 'category' END,
CASE WHEN i<1000 THEN printf('list-%03d',i) ELSE printf('category-%03d',i-1000) END,
'2026-12-15T00:00:00Z' FROM n`, 1024)
	if err := service.LoadCategories(ctx); err != nil {
		t.Fatal(err)
	}
	payload, err := service.ExportConfigTransfer(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var document application.ConfigTransferDocument
	if err := json.Unmarshal(payload, &document); err != nil || document.Version != "config-transfer-v1.4" {
		t.Fatalf("exact older-reader boundary should stay compatible: %s, %v", document.Version, err)
	}
	if err := service.RemoveCategory(ctx, "category-024", application.CategoryListsDetach); err != nil {
		t.Fatal(err)
	}
	payload, err = service.ExportConfigTransfer(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(payload, &document); err != nil || document.Version != "config-transfer-v1.5" || len(document.Removals) != 1025 {
		t.Fatalf("large removal set needs a version old readers refuse: %s, %v", document.Version, err)
	}
	// Such a v1.4 file could already be exported by an older running process.
	// Import it completely, while new exports protect that same older reader.
	document.Version = "config-transfer-v1.4"
	legacy, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	destinationRoot := newDataRoot(t)
	destination, imported := open(destinationRoot)
	preview, _, err := imported.PreviewConfigTransfer(legacy, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := imported.ApplyConfigTransfer(ctx, preview.Digest, legacy, nil); err != nil {
		t.Fatal(err)
	}
	if err := destination.Close(); err != nil {
		t.Fatal(err)
	}
	_, imported = open(destinationRoot)
	if len(imported.ListDetails()) != 0 || len(imported.Categories()) != 0 {
		t.Fatal("an imported removal was resurrected on startup")
	}
	payload, err = imported.ExportConfigTransfer(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(payload, &document); err != nil || document.Version != "config-transfer-v1.5" || len(document.Removals) != 1025 {
		t.Fatalf("re-export did not preserve and protect the legacy removals: %s, %v", document.Version, err)
	}
}
