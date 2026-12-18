// Package event provides bounded, best-effort change notifications. Durable
// synchronization remains authoritative, so slow subscribers may miss hints.
package event

import "sync"

type Change struct {
	Type     string `json:"type"`
	Sequence int64  `json:"sequence,omitempty"`
	Revision int64  `json:"revision,omitempty"`
}

// One slot per hint kind. Preserve first-publication order within a burst.
type Batch struct {
	changes [4]Change
	count   int
}

func (b *Batch) Changes() []Change { return b.changes[:b.count] }

type Broker struct {
	mu          sync.Mutex
	subscribers map[chan struct{}]*Batch
}

func NewBroker() *Broker {
	return &Broker{subscribers: make(map[chan struct{}]*Batch)}
}

func (b *Broker) Subscribe() chan struct{} {
	ch := make(chan struct{}, 1)
	b.mu.Lock()
	b.subscribers[ch] = &Batch{}
	b.mu.Unlock()
	return ch
}

func (b *Broker) Unsubscribe(ch chan struct{}) {
	b.mu.Lock()
	delete(b.subscribers, ch)
	b.mu.Unlock()
}

func (b *Broker) Take(ch chan struct{}) Batch {
	b.mu.Lock()
	defer b.mu.Unlock()
	pending := b.subscribers[ch]
	batch := *pending
	pending.count = 0
	return batch
}

func (b *Broker) Publish(change Change) {
	b.mu.Lock()
	defer b.mu.Unlock()
next:
	for ch, pending := range b.subscribers {
		for i, existing := range pending.Changes() {
			if existing.Type == change.Type {
				pending.changes[i] = change
				continue next
			}
		}
		if pending.count == len(pending.changes) {
			continue
		}
		pending.changes[pending.count] = change
		pending.count++
		if pending.count == 1 {
			ch <- struct{}{}
		}
	}
}
