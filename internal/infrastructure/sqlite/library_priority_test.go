package sqlite

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestLibraryPriorityRoundTripsAndRejectsMalformedReplacement(t *testing.T) {
	store := categoryTestStore(t)
	ctx := context.Background()
	want := []string{"youtube", "example", "telegram"}
	if err := store.SetDefaultPriority(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := store.DefaultPriority(ctx)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("priority=%#v err=%v", got, err)
	}
	if err := store.SetDefaultPriority(ctx, []string{"youtube", "youtube"}); err == nil {
		t.Fatal("duplicate library priority accepted")
	}
	got, err = store.DefaultPriority(ctx)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("malformed replacement changed stored order=%#v err=%v", got, err)
	}
	if err := store.SetDefaultPriority(ctx, []string{"bad id"}); err == nil {
		t.Fatal("invalid list id accepted")
	}
	// Empty is a valid sparse store operation (the application enforces a full
	// permutation); this boundary may still clear stale rows during import.
	if err := store.SetDefaultPriority(ctx, nil); err != nil {
		t.Fatal("empty library priority replacement failed")
	}
}

func TestLibraryPrioritySchemaExistsAfterFreshMigration(t *testing.T) {
	store := categoryTestStore(t)
	var count int
	if err := store.db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='library_list_priorities'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("library priority table count=%d", count)
	}
}

func TestLibraryPriorityRoundTripsMoreThan128Lists(t *testing.T) {
	store := categoryTestStore(t)
	want := make([]string, 129)
	for i := range want {
		want[i] = fmt.Sprintf("list-%03d", i)
	}
	if err := store.SetDefaultPriority(context.Background(), want); err != nil {
		t.Fatal(err)
	}
	got, err := store.DefaultPriority(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		tail := ""
		if len(got) > 0 {
			tail = got[len(got)-1]
		}
		t.Fatalf("priority length=%d, want %d; tail=%q", len(got), len(want), tail)
	}
}

func TestLibraryPriorityRefusesAnOldOrderDuringConfigTransfer(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	_, source, ids := capacityTransferPublication(t, newDataRoot(t))
	custom, err := source.CreateCustomList(ctx, "Added by transfer", []string{"imported.example"})
	if err != nil {
		t.Fatal(err)
	}
	slices.Reverse(ids)
	if err := source.SetDefaultPriority(ctx, append([]string{custom.ID}, ids...)); err != nil {
		t.Fatal(err)
	}
	payload, err := source.ExportConfigTransfer(ctx)
	if err != nil {
		t.Fatal(err)
	}

	root := newDataRoot(t)
	store, destination, oldIDs := capacityTransferPublication(t, root)
	preview, _, err := destination.PreviewConfigTransfer(payload, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Another window submits its earlier selection while the import holds
	// the only SQLite connection, just before the transaction commits.
	staleResult := make(chan error, 1)
	reachedStorage := make(chan struct{}, 1)
	store.publicationPreflight = func() error {
		reachedStorage <- struct{}{}
		return nil
	}
	store.configTransferPreflight = func() error {
		started := make(chan struct{})
		go func() {
			close(started)
			staleResult <- destination.SetDefaultPriority(ctx, oldIDs)
		}()
		<-started
		// Release the commit when an unguarded edit reaches storage or
		// when the guarded edit remains blocked. The assertions below
		// concern the refusal and the durable order, independent of timing.
		select {
		case <-reachedStorage:
		case <-time.After(120 * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
		return nil
	}
	if _, err := destination.ApplyConfigTransfer(ctx, preview.Digest, payload, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-staleResult:
		if err == nil || err.Error() != "invalid default priority" {
			t.Errorf("expected stale selection to be refused, got %v", err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, restored, _ := capacityTransferPublication(t, root)
	stored, err := reopened.DefaultPriority(ctx)
	if err != nil {
		t.Fatal(err)
	}
	shown, err := restored.DefaultPriority(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored) != len(ids)+1 || !strings.HasPrefix(stored[0], "custom-") || !slices.Equal(stored[1:], ids) || !slices.Equal(shown, stored) {
		t.Fatalf("transferred order changed after reopening: stored=%v effective=%v", stored, shown)
	}
}
