package sqlite

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
)

func TestDevicePagesAndInternalRegistryKeepAllBindingsAfterReopen(t *testing.T) {
	ctx := t.Context()
	root := newDataRoot(t)
	store, err := Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	bound, output := createBoundDevice(t, store)
	// Tied creation times exercise both sides of the ID comparison.
	// The bound connection sorts last, despite being inserted first.
	for i := 200; i >= 1; i-- {
		d := bound
		d.ID = fmt.Sprintf("%032x", i)
		if err := store.CreateDevice(ctx, d); err != nil {
			t.Fatal(err)
		}
		if i == 2 {
			exact, err := store.DevicePage(ctx, "")
			if err != nil || len(exact.Devices) != 200 || exact.NextCursor != "" {
				t.Fatalf("200 rows returned %d, next=%q err=%v", len(exact.Devices), exact.NextCursor, err)
			}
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
	all, err := reopened.Devices(ctx)
	if err != nil || len(all) != 201 || all[200].ID != bound.ID {
		t.Fatalf("internal registry returned %d of 201: %v", len(all), err)
	}
	first, err := reopened.DevicePage(ctx, "")
	if err != nil || len(first.Devices) != 200 || first.NextCursor != all[199].ID || len(first.Uses) != 0 {
		t.Fatalf("first page size=%d next=%q uses=%d err=%v", len(first.Devices), first.NextCursor, len(first.Uses), err)
	}
	second, err := reopened.DevicePage(ctx, first.NextCursor)
	if err != nil || len(second.Devices) != 1 || second.Devices[0].ID != bound.ID || second.NextCursor != "" || len(second.Uses[bound.ID]) != 1 || second.Uses[bound.ID][0].OutputID != output.ID {
		t.Fatalf("missing bound row or uses: %v", err)
	}
	later := bound
	later.ID = strings.Repeat("0", 32)
	later.CreatedAt = bound.CreatedAt.Add(time.Second)
	later.UpdatedAt = later.CreatedAt
	if err := reopened.CreateDevice(ctx, later); err != nil {
		t.Fatal(err)
	}
	following, err := reopened.DevicePage(ctx, first.NextCursor)
	if err != nil || len(following.Devices) != 2 || following.Devices[1].ID != later.ID {
		t.Fatalf("creation time did not take precedence over ID: %v", err)
	}
	if err := reopened.DeleteDevice(ctx, first.NextCursor); err != nil {
		t.Fatal(err)
	}
	for _, cursor := range []string{first.NextCursor, "bad", strings.Repeat("e", 32)} {
		if _, err := reopened.DevicePage(ctx, cursor); !errors.Is(err, application.ErrNotFound) {
			t.Errorf("cursor %q: %v", cursor, err)
		}
	}
}
