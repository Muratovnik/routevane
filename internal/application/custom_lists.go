package application

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
)

const MaxCustomListEntries = 1024

// The reserved prefix keeps operator definitions separate from shipped IDs.

const customListIDPrefix = "custom-"

// maxCustomLists bounds the operator-defined part of the catalog the same
// way one composition part is bounded. The shipped catalog is bounded by its
// directory; this registry has no directory, so the bound lives here.
const maxCustomLists = maxCompositionItems

type CustomList struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Domains   []string  `json:"domains"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// customListRegistry is the in-process copy of the stored custom lists.
// The process lock guarantees a single writer over the database, so a
// write-through registry cannot drift from the store while the process lives;
// LoadCustomLists re-reads it at startup.
type customListRegistry struct {
	mu    sync.RWMutex
	lists map[string]CustomList
}

// LoadCustomLists hydrates the registry from the store. It runs once at
// composition time; every later write goes through the store first and the
// registry second, so what the planner reads is never ahead of what a restart
// would read back.
func (s *PublicationService) LoadCustomLists(ctx context.Context) error {
	stored, err := s.config.Store.CustomLists(ctx)
	if err != nil {
		return fmt.Errorf("load custom lists: %w", err)
	}
	lists := make(map[string]CustomList, len(stored))
	for _, list := range stored {
		normalized, err := normalizedCustomList(list)
		if err != nil {
			return fmt.Errorf("load custom lists: %w", err)
		}
		lists[normalized.ID] = normalized
	}
	s.custom.mu.Lock()
	s.custom.lists = lists
	s.custom.mu.Unlock()
	return nil
}

// CreateCustomList stores one operator-defined list and makes it
// selectable at once. The identity is generated, never operator-supplied: the
// title is presentation and may repeat, while the id must stay a stable slug.
func (s *PublicationService) CreateCustomList(ctx context.Context, title string, domains []string) (CustomList, error) {
	return s.CreateListFromSources(ctx, title, domains, nil)
}

type composedListStore interface {
	CreateListFromSources(context.Context, CustomList, []CustomSource) error
}

// CreateListFromSources commits the list and all its feeds together. No network
// read is needed to save a definition, and preview never writes to the store.
func (s *PublicationService) CreateListFromSources(ctx context.Context, title string, domains, urls []string) (CustomList, error) {
	urls = domain.StableStrings(urls)
	if len(domains) == 0 && len(urls) == 0 {
		return CustomList{}, fmt.Errorf("empty custom list")
	}
	if len(urls) > maxCustomSourcesPerList {
		return CustomList{}, fmt.Errorf("feed source limit reached")
	}
	for _, url := range urls {
		if err := s.validateImportURL(url); err != nil {
			return CustomList{}, err
		}
	}
	if domains == nil {
		domains = []string{}
	}
	cleanTitle, cleanDomains, err := validCustomListInput(title, domains)
	if err != nil {
		return CustomList{}, err
	}
	now := s.config.Clock.Now().UTC()
	if now.IsZero() {
		return CustomList{}, fmt.Errorf("clock returned zero time")
	}
	s.publicationMu.Lock()
	defer s.publicationMu.Unlock()
	s.tuning.mu.RLock()
	remaining := maxCustomSourcesTotal
	for _, tuning := range s.tuning.byID {
		remaining -= len(tuning.CustomSources)
	}
	s.tuning.mu.RUnlock()
	if len(urls) > remaining {
		return CustomList{}, fmt.Errorf("feed source limit reached")
	}
	s.custom.mu.RLock()
	total := len(s.custom.lists)
	s.custom.mu.RUnlock()
	if total >= maxCustomLists {
		return CustomList{}, fmt.Errorf("custom list limit reached")
	}
	for attempt := 0; attempt < 8; attempt++ {
		suffix, err := randomHex(s.config.Entropy, 8)
		if err != nil {
			return CustomList{}, fmt.Errorf("generate custom list identity: %w", err)
		}
		list := CustomList{ID: customListIDPrefix + suffix, Title: cleanTitle, Domains: cleanDomains, CreatedAt: now, UpdatedAt: now}
		// The shipped catalog cannot use the reserved prefix, but the check
		// costs nothing and turns a violated assumption into a retry.
		if _, taken := s.config.Definitions[list.ID]; taken {
			continue
		}
		feeds := make([]CustomSource, 0, len(urls))
		for _, url := range urls {
			sourceID, err := randomHex(s.config.Entropy, 8)
			if err != nil {
				return CustomList{}, fmt.Errorf("generate feed identity: %w", err)
			}
			feeds = append(feeds, CustomSource{ID: customSourceIDPrefix + sourceID, ListID: list.ID, URL: url, Format: domain.FeedFormatRules, CreatedAt: now, UpdatedAt: now})
		}
		if len(feeds) == 0 {
			err = s.config.Store.CreateCustomList(ctx, list)
		} else {
			store, ok := s.config.Store.(composedListStore)
			if !ok {
				return CustomList{}, ErrPublicationStorage
			}
			err = store.CreateListFromSources(ctx, list, feeds)
		}
		if errors.Is(err, ErrIdentityCollision) {
			continue
		}
		if err != nil {
			return CustomList{}, err
		}
		s.registryMu.Lock()
		s.custom.mu.Lock()
		s.custom.lists[list.ID] = list
		s.custom.mu.Unlock()
		if len(feeds) > 0 {
			s.tuning.mu.Lock()
			s.storeTuningLocked(list.ID, ListTuning{CustomSources: feeds})
			s.tuning.mu.Unlock()
		}
		s.registryMu.Unlock()
		s.publicationGeneration++
		return list, nil
	}
	return CustomList{}, ErrIdentityCollision
}

// UpdateCustomList replaces the mutable part of one custom list: its
// title and its domains. Identity and creation time are immutable, and the
// change reaches a published file only through the next refresh-and-rebuild,
// exactly as a shipped catalog edit would.
func (s *PublicationService) UpdateCustomList(ctx context.Context, id, title string, domains []string) (CustomList, error) {
	s.publicationMu.Lock()
	defer s.publicationMu.Unlock()
	s.custom.mu.RLock()
	current, ok := s.custom.lists[id]
	s.custom.mu.RUnlock()
	if !ok {
		return CustomList{}, ErrNotFound
	}
	// Renaming must not rebuild the definition from a filtered list projection.
	if domains == nil {
		domains = current.Domains
	} else if len(domains) == 0 {
		return CustomList{}, fmt.Errorf("empty custom list")
	}
	cleanTitle, cleanDomains, err := validCustomListInput(title, domains)
	if err != nil {
		return CustomList{}, err
	}
	now := s.config.Clock.Now().UTC()
	if now.IsZero() {
		return CustomList{}, fmt.Errorf("clock returned zero time")
	}
	updated := CustomList{ID: current.ID, Title: cleanTitle, Domains: cleanDomains, CreatedAt: current.CreatedAt, UpdatedAt: now}
	if err := s.config.Store.UpdateCustomList(ctx, updated); err != nil {
		return CustomList{}, err
	}
	s.custom.mu.Lock()
	s.custom.lists[updated.ID] = updated
	s.custom.mu.Unlock()
	s.publicationGeneration++
	return updated, nil
}

// customLists lists the registry in stable id order.
func (s *PublicationService) customLists() []CustomList {
	s.registryMu.RLock()
	defer s.registryMu.RUnlock()
	s.custom.mu.RLock()
	lists := make([]CustomList, 0, len(s.custom.lists))
	for _, list := range s.custom.lists {
		lists = append(lists, list)
	}
	s.custom.mu.RUnlock()
	slices.SortFunc(lists, func(a, b CustomList) int { return cmp.Compare(a.ID, b.ID) })
	return lists
}

// definition resolves one list id against the shipped catalog first and the
// custom registry second, then applies the operator's tuning. Every
// composition, refresh, preview, and build lookup goes through here, so an
// operator-defined list and an operator correction behave the same
// everywhere or nowhere.
func (s *PublicationService) definition(id string) (domain.ListDefinition, bool) {
	base, ok := s.baseDefinition(id)
	if !ok {
		return domain.ListDefinition{}, false
	}
	return s.tunedDefinition(base), true
}

func (s *PublicationService) hasDefinition(id string) bool {
	_, ok := s.definition(id)
	return ok
}

// Custom definitions share the catalog revision so a single plan can use
// both. The original wire field "domains" now carries all three rule shapes.
func customListDefinition(list CustomList, catalogRevision string) domain.ListDefinition {
	seeds := make([]domain.Seed, 0, len(list.Domains))
	for _, value := range list.Domains {
		_, kind, _ := domain.NormalizeRuleValue(value)
		seeds = append(seeds, domain.Seed{
			Kind: kind, Value: value, ComponentID: "web",
			SourceID: "manual:custom:" + list.ID, SourceClass: domain.SourceManual,
		})
	}
	return domain.ListDefinition{
		ID: list.ID, Title: list.Title, KeepFeedAddresses: true,
		Components:      []domain.ComponentDefinition{{ID: "web", Required: true}},
		Seeds:           seeds,
		CatalogRevision: catalogRevision,
	}
}

// A definition may have no static rows when its data comes from feeds.
// Creation checks the pair together. A later export intentionally omits URLs.
func validCustomListInput(title string, domains []string) (string, []string, error) {
	cleanTitle, ok := validObjectName(title)
	if !ok {
		return "", nil, fmt.Errorf("invalid custom list title")
	}
	if domains == nil || len(domains) > MaxCustomListEntries {
		return "", nil, fmt.Errorf("invalid custom list domains")
	}
	normalized := make([]string, 0, len(domains))
	for _, value := range domains {
		cleanDomain, _, err := domain.NormalizeRuleValue(value)
		if err != nil {
			return "", nil, invalidDestination(value)
		}
		normalized = append(normalized, cleanDomain)
	}
	return cleanTitle, domain.StableStrings(normalized), nil
}

// normalizedCustomList checks one stored row against the same grammar a
// request passes, so a store edited by hand cannot smuggle an unplannable
// definition into the registry.
func normalizedCustomList(list CustomList) (CustomList, error) {
	if !strings.HasPrefix(list.ID, customListIDPrefix) || domain.ValidateSlug(list.ID) != nil {
		return CustomList{}, fmt.Errorf("invalid custom list identity %q", list.ID)
	}
	if list.CreatedAt.IsZero() || list.UpdatedAt.IsZero() {
		return CustomList{}, fmt.Errorf("invalid custom list moments for %q", list.ID)
	}
	title, domains, err := validCustomListInput(list.Title, list.Domains)
	if err != nil {
		return CustomList{}, fmt.Errorf("invalid stored custom list %q", list.ID)
	}
	list.Title, list.Domains = title, domains
	return list, nil
}
