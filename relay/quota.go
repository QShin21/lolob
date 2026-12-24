package main

import (
	"net"
	"strings"
	"sync"

	"github.com/pion/turn/v4"
)

type allocation struct {
	label   string
	pending bool
	peers   int
}

type quota struct {
	mu             sync.Mutex
	total, perUser int
	clients        map[string]*allocation
	users          map[string]int
}

func newQuota(c turnConfig) *quota {
	return &quota{total: c.MaxPort - c.MinPort + 1, perUser: c.MaxAllocationsPerUser, clients: make(map[string]*allocation), users: make(map[string]int)}
}

func clientID(a net.Addr) string { return a.Network() + "/" + a.String() }

// UDP 和多个 TCP 连接可同时通过认证，须在 Pion 尝试绑定端口前预占配额。
func (q *quota) reserve(name, _ string, src net.Addr) bool {
	_, label, _ := strings.Cut(name, ":")
	id := clientID(src)
	q.mu.Lock()
	defer q.mu.Unlock()
	if label == "" || len(q.clients) >= q.total || q.users[label] >= q.perUser || q.clients[id] != nil {
		return false
	}
	q.users[label]++
	q.clients[id] = &allocation{label: label, pending: true}
	return true
}

func (q *quota) release(src net.Addr, onlyPending bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	id := clientID(src)
	a := q.clients[id]
	if a == nil || onlyPending && !a.pending {
		return
	}
	delete(q.clients, id)
	q.users[a.label]--
	if q.users[a.label] == 0 {
		delete(q.users, a.label)
	}
}

func (q *quota) room(src net.Addr) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	a := q.clients[clientID(src)]
	return a != nil && a.peers < 256
}

func (q *quota) change(src net.Addr, delta int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if a := q.clients[clientID(src)]; a != nil {
		a.peers = max(0, a.peers+delta)
	}
}

func (q *quota) events() turn.EventHandler {
	return turn.EventHandler{
		OnAllocationCreated: func(src, _ net.Addr, _, _, _ string, _ net.Addr, _ int) {
			q.mu.Lock()
			defer q.mu.Unlock()
			if a := q.clients[clientID(src)]; a != nil {
				a.pending = false
			}
		},
		OnAllocationError:   func(src, _ net.Addr, _, _ string) { q.release(src, true) },
		OnAllocationDeleted: func(src, _ net.Addr, _, _, _ string) { q.release(src, false) },
		OnPermissionCreated: func(src, _ net.Addr, _, _, _ string, _ net.Addr, _ net.IP) { q.change(src, 1) },
		OnPermissionDeleted: func(src, _ net.Addr, _, _, _ string, _ net.Addr, _ net.IP) { q.change(src, -1) },
		OnChannelCreated:    func(src, _ net.Addr, _, _, _ string, _, _ net.Addr, _ uint16) { q.change(src, 1) },
		OnChannelDeleted:    func(src, _ net.Addr, _, _, _ string, _, _ net.Addr, _ uint16) { q.change(src, -1) },
	}
}
