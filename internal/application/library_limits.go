package application

import "fmt"

// Library bounds apply to both storage writes and complete registry reads.
// The disabled-source budget covers all sources in the bounded catalog
// (1000 lists with 128 sources) plus the 64 operator-added feeds. Unlike the
// old shared registry read limit, it cannot truncate a valid catalog's choices.
const (
	LibraryMembershipLimit     = 16_384
	LibraryVerdictLimit        = 16_384
	LibraryDisabledSourceLimit = 128_064
	LibraryRemovalLimit        = 2048
	ListVerdictLimit           = 2048
)

// LibraryCapacityError describes a rejected atomic edit. Projected is the
// resulting row count before rollback; no part of that edit was committed.
type LibraryCapacityError struct {
	Resource  string
	Projected int
	Maximum   int
}

func (e LibraryCapacityError) Error() string {
	return fmt.Sprintf("library %s limit exceeded: %d > %d", e.Resource, e.Projected, e.Maximum)
}
