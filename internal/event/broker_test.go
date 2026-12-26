package event

import "testing"

func TestBatchKeepsOneHintPerKind(t *testing.T) {
	broker := NewBroker()
	ch := broker.Subscribe()
	kinds := []string{"notes", "preferences", "ai", "tag_settings", "assets"}
	for _, kind := range kinds {
		broker.Publish(Change{Type: kind, Sequence: 1})
	}
	broker.Publish(Change{Type: "assets", Sequence: 2})
	batch := broker.Take(ch)
	changes := batch.Changes()
	if len(changes) != len(kinds) {
		t.Fatalf("changes = %+v", changes)
	}
	if last := changes[len(changes)-1]; last.Type != "assets" || last.Sequence != 2 {
		t.Fatalf("latest assets hint = %+v", last)
	}
}
