package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
)

type activityBatchStore struct {
	publicationFakeStore
	sizes    []int
	failLast bool
}

func (s *activityBatchStore) OutputActivities(_ context.Context, ids []string) (map[string]OutputActivity, error) {
	s.sizes = append(s.sizes, len(ids))
	if len(ids) > 12800 || (s.failLast && len(s.sizes) > 1) {
		return nil, errors.New("activity unavailable")
	}
	activities := make(map[string]OutputActivity, len(ids))
	for _, id := range ids {
		activities[id] = OutputActivity{DeviceName: id}
	}
	return activities, nil
}

func TestOutputActivitiesRetainEveryFormatOrOmitTheWholeUnavailableState(t *testing.T) {
	outputs := make([]Output, 12900)
	for i := range outputs {
		outputs[i].ID = fmt.Sprintf("%032x", i)
	}
	store := &activityBatchStore{}
	publication := &PublicationService{config: PublicationConfig{Store: store}}
	result := publication.outputActivities(t.Context(), outputs)
	if len(result) != len(outputs) || !slices.Equal(store.sizes, []int{12800, 100}) {
		t.Fatalf("activities=%d batches=%v", len(result), store.sizes)
	}
	for _, output := range outputs {
		if result[output.ID].DeviceName != output.ID {
			t.Fatalf("missing activity for %s", output.ID)
		}
	}
	store.failLast = true
	store.sizes = nil
	if got := publication.outputActivities(t.Context(), outputs); got != nil || !slices.Equal(store.sizes, []int{12800, 100}) {
		t.Fatalf("partial state: activities=%d batches=%v", len(got), store.sizes)
	}
}
