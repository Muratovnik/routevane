package sqlite

import (
	"fmt"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
)

func TestOutputsByProfileKeepsFormatsAcrossCatalogChanges(t *testing.T) {
	ctx := t.Context()
	root := newDataRoot(t)
	store, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	_, first := createBoundDevice(t, store)
	// The catalog can replace its 64 targets without retiring old formats.
	// Reverse insertion and identical times force an ID tie-break on both pages.
	for i := 128; i > 0; i-- {
		o := first
		o.ID = fmt.Sprintf("%032x", i)
		o.CreatedAt = first.CreatedAt.Add(time.Hour)
		o.TargetID = fmt.Sprintf("format-%03d", i)
		if err := store.CreateOutput(ctx, application.NewOutput{Output: o}); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	check := func(want int) {
		t.Helper()
		outputs, err := reopened.OutputsByProfile(ctx, first.ProfileID)
		if err != nil || len(outputs) != want || outputs[0].ID != first.ID {
			t.Fatalf("loaded %d of %d formats: %v", len(outputs), want, err)
		}
		for i, output := range outputs[1:] {
			if output.ID != fmt.Sprintf("%032x", i+1) {
				t.Fatalf("format %d=%s", i+1, output.ID)
			}
		}
	}
	check(129)
	if err := reopened.RemoveOutput(ctx, fmt.Sprintf("%032x", 128), first.CreatedAt.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	check(128)
}
