package studiousage

import (
	"container/list"
	"sync"
	"time"
)

// dedupeState of one event id.
type dedupeState int

const (
	stateInFlight dedupeState = iota + 1
	stateForwarded
)

type dedupeEntry struct {
	id      string
	state   dedupeState
	expires time.Time
}

// Deduper is a bounded, in-memory record of event ids seen in the last TTL.
// It removes retried submissions within one server process. It is NOT
// exactly-once: a restart, a second instance, or a lost response after GA4
// accepted an event can still produce a duplicate.
type Deduper struct {
	mu    sync.Mutex
	ttl   time.Duration
	max   int
	order *list.List // oldest first
	index map[string]*list.Element
	now   func() time.Time
}

// NewDeduper keeps at most max ids for ttl each.
func NewDeduper(ttl time.Duration, max int) *Deduper {
	return &Deduper{ttl: ttl, max: max, order: list.New(), index: map[string]*list.Element{}, now: time.Now}
}

func (d *Deduper) expire(now time.Time) {
	for e := d.order.Front(); e != nil; {
		ent := e.Value.(*dedupeEntry)
		if ent.expires.After(now) {
			return
		}
		next := e.Next()
		d.order.Remove(e)
		delete(d.index, ent.id)
		e = next
	}
}

// Reserve marks id in flight. It returns false if the id was already
// forwarded or is being forwarded by a concurrent request.
func (d *Deduper) Reserve(id string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.now()
	d.expire(now)
	if _, seen := d.index[id]; seen {
		return false
	}
	for d.order.Len() >= d.max {
		oldest := d.order.Front()
		d.order.Remove(oldest)
		delete(d.index, oldest.Value.(*dedupeEntry).id)
	}
	d.index[id] = d.order.PushBack(&dedupeEntry{id: id, state: stateInFlight, expires: now.Add(d.ttl)})
	return true
}

// Commit records a reserved id as forwarded for the rest of its TTL.
func (d *Deduper) Commit(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if e, ok := d.index[id]; ok {
		e.Value.(*dedupeEntry).state = stateForwarded
	}
}

// Release forgets a reserved id so a later retry can forward it.
func (d *Deduper) Release(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if e, ok := d.index[id]; ok && e.Value.(*dedupeEntry).state == stateInFlight {
		d.order.Remove(e)
		delete(d.index, id)
	}
}

// Len reports how many ids are held (for tests and health logging).
func (d *Deduper) Len() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.order.Len()
}
