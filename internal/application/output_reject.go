package application

import (
	"context"
	"errors"
	"slices"

	"github.com/Muratovnik/routevane/internal/domain"
)

var ErrFQDNReject = errors.New("invalid Keenetic FQDN list route policy")

type outputRejectStore interface {
	UpdateOutputFQDNReject(context.Context, string, string, bool) error
}

func (s *PublicationService) SetOutputFQDNReject(ctx context.Context, outputID, listID string, reject bool) (Output, error) {
	s.publicationMu.RLock()
	defer s.publicationMu.RUnlock()
	out, err := s.writableOutput(ctx, outputID)
	if err != nil {
		return Output{}, err
	}
	if out.RendererID != "keenetic-fqdn-group" || domain.ValidateSlug(listID) != nil {
		return Output{}, ErrFQDNReject
	}
	if reject {
		profile, err := s.Profile(ctx, out.ProfileID)
		if err != nil {
			return Output{}, err
		}
		if !slices.Contains(s.ResolvedLists(profile), listID) {
			return Output{}, ErrFQDNReject
		}
	}
	store, ok := s.config.Store.(outputRejectStore)
	if !ok {
		return Output{}, ErrFQDNReject
	}
	if err := store.UpdateOutputFQDNReject(ctx, out.ID, listID, reject); err != nil {
		return Output{}, err
	}
	return s.Output(ctx, out.ID)
}
