package application

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"github.com/Muratovnik/routevane/internal/domain"
	"github.com/Muratovnik/routevane/internal/planner"
)

type ImportPreview struct {
	Values     []string       `json:"values"`
	Skipped    int            `json:"skipped"`
	Duplicates int            `json:"duplicates"`
	Refused    map[string]int `json:"refused"`
}

func (s *PublicationService) validateImportURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.RawQuery != "" || u.ForceQuery || strings.EqualFold(u.Hostname(), "github.com") || len(raw) < 12 || s.config.FeedURL == nil || s.config.FeedURL(raw) != nil {
		return errors.New("invalid public file URL")
	}
	return nil
}

// PreviewImport uses exactly the source class and decoder of future refreshes.
// It does not create observations, touch a list or contact any device.
func (s *PublicationService) PreviewImport(ctx context.Context, raw string) (ImportPreview, error) {
	preview := ImportPreview{Values: []string{}, Refused: map[string]int{}}
	if err := s.validateImportURL(raw); err != nil {
		return preview, err
	}
	source := s.config.Sources[domain.SourceHTTP]
	if source == nil {
		return preview, errors.New("feed unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, SourceTimeout)
	defer cancel()
	spec := customSourceDefinition(CustomSource{ID: "feed-preview", URL: raw, Format: domain.FeedFormatRules}, "web")
	result, err := source.Observe(ctx, SourceRequest{ListID: "custom-preview", SourceID: spec.ID, SourceRevision: spec.Revision, ComponentID: spec.ComponentID, URL: spec.URL, Format: spec.Format, SourceClass: spec.Class, ObservedAt: s.config.Clock.Now().UTC()})
	if err != nil {
		return preview, errors.New("could not read rule feed")
	}
	preview.Skipped = result.Skipped
	seen := map[string]struct{}{}
	for _, sighting := range result.Sightings {
		if reason := planner.FeedRefusal(sighting.Resource); reason != "" {
			preview.Refused[reason]++
			continue
		}
		value := sighting.Resource.CanonicalValue()
		if _, ok := seen[value]; ok {
			preview.Duplicates++
			continue
		}
		seen[value] = struct{}{}
	}
	preview.Values = sortedKeys(seen)
	return preview, nil
}
