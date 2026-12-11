package application

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
)

var ErrFQDNImportConflict = errors.New("FQDN group import no longer matches the original request")
var ErrFQDNImportInvalid = errors.New("invalid Keenetic FQDN group import")

type fqdnImportStore interface {
	ImportFQDNGroup(ctx context.Context, outputID, profileID string, list CustomList, priority []string, reject bool) error
}

// ImportFQDNGroup transfers a reviewed snapshot into the local library. A lost
// reply can be retried after restart without duplicating or overwriting a list.
func (s *PublicationService) ImportFQDNGroup(ctx context.Context, outputID, requestID, title string, entries []string, reject bool) (CustomList, error) {
	if !isHexID(requestID) || len(entries) == 0 {
		return CustomList{}, ErrFQDNImportInvalid
	}
	title, entries, err := validCustomListInput(title, entries)
	if err != nil {
		return CustomList{}, fmt.Errorf("%w: %w", ErrFQDNImportInvalid, err)
	}
	s.publicationMu.Lock()
	defer s.publicationMu.Unlock()
	out, err := s.Output(ctx, outputID)
	if err != nil {
		return CustomList{}, err
	}
	if out.RendererID != "keenetic-fqdn-group" {
		return CustomList{}, ErrFQDNImportInvalid
	}
	profile, err := s.Profile(ctx, out.ProfileID)
	if err != nil {
		return CustomList{}, err
	}
	if err := profile.writable(); err != nil {
		return CustomList{}, err
	}
	digest := sha256.Sum256([]byte(outputID + ":" + requestID))
	id := fmt.Sprintf("%s%x", customListIDPrefix, digest[:8])
	s.custom.mu.RLock()
	current, exists := s.custom.lists[id]
	count := len(s.custom.lists)
	s.custom.mu.RUnlock()
	if exists {
		if current.Title != title || !slices.Equal(current.Domains, entries) || !slices.Contains(profile.Lists, id) || slices.Contains(out.FQDNRejectLists, id) != reject {
			return CustomList{}, ErrFQDNImportConflict
		}
		return current, nil
	}
	priority := s.ResolvedLists(profile)
	if len(profile.Lists) >= maxCompositionItems || len(priority) >= maxCompositionItems || count >= maxCustomLists {
		return CustomList{}, ErrFQDNImportInvalid
	}
	now := s.config.Clock.Now().UTC()
	list := CustomList{ID: id, Title: title, Domains: entries, CreatedAt: now, UpdatedAt: now}
	store, ok := s.config.Store.(fqdnImportStore)
	if !ok {
		return CustomList{}, ErrPublicationStorage
	}
	if err := store.ImportFQDNGroup(ctx, out.ID, profile.ID, list, append(priority, id), reject); err != nil {
		return CustomList{}, err
	}
	s.custom.mu.Lock()
	s.custom.lists[id] = list
	s.custom.mu.Unlock()
	s.publicationGeneration++
	return list, nil
}
