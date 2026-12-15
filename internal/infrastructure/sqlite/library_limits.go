package sqlite

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/Muratovnik/routevane/internal/application"
)

// checkLibraryCapacity runs inside the edit's transaction. Counting after the
// write admits replacements at the bound and lets the caller roll back the
// entire batch, including an earlier update in that same action.
func checkLibraryCapacity(ctx context.Context, tx *sql.Tx, resource string, maximum int, query string, args ...any) error {
	var count int
	if err := tx.QueryRowContext(ctx, query, args...).Scan(&count); err != nil {
		return fmt.Errorf("check library %s capacity: %w", resource, err)
	}
	if count > maximum {
		return application.LibraryCapacityError{Resource: resource, Projected: count, Maximum: maximum}
	}
	return nil
}
