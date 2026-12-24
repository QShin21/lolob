package main

import (
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"time"
)

// HTTP 升级后的连接及 TURN 的半开连接也计入上限。
type limitedListener struct {
	net.Listener
	mu           sync.Mutex
	active       map[*trackedConn]struct{}
	limit        int
	turn, closed bool
}

func limitListener(l net.Listener, n int, turn bool) *limitedListener {
	return &limitedListener{Listener: l, limit: n, turn: turn, active: make(map[*trackedConn]struct{})}
}

func (l *limitedListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		l.mu.Lock()
		if len(l.active) >= l.limit || l.closed {
			l.mu.Unlock()
			c.Close()
			continue
		}
		t := &trackedConn{Conn: c, owner: l}
		l.active[t] = struct{}{}
		l.mu.Unlock()
		if l.turn {
			return &turnConn{trackedConn: t}, nil
		}
		return t, nil
	}
}

func (l *limitedListener) disconnect() {
	l.mu.Lock()
	l.closed = true
	for c := range l.active {
		c.Conn.Close()
	}
	l.mu.Unlock()
}

type trackedConn struct {
	net.Conn
	owner *limitedListener
}

func (c *trackedConn) Close() error {
	err := c.Conn.Close()
	c.owner.mu.Lock()
	delete(c.owner.active, c)
	c.owner.mu.Unlock()
	return err
}

type turnConn struct{ *trackedConn }

func (c *turnConn) Write(p []byte) (int, error) {
	c.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return c.Conn.Write(p)
}

// 先按完整帧读取并用 int 校验长度，避免 TCP 分片导致下游按不可信长度反复累积。
func (c *turnConn) Read(p []byte) (int, error) {
	if len(p) < 20 {
		return 0, io.ErrShortBuffer
	}
	c.SetReadDeadline(time.Now().Add(5 * time.Minute))
	if _, err := io.ReadFull(c.Conn, p[:4]); err != nil {
		return 0, err
	}
	n := int(binary.BigEndian.Uint16(p[2:4]))
	switch p[0] >> 6 {
	case 0:
		n += 20
	case 1:
		n = 4 + (n+3)&^3
	default:
		return 0, errors.New("无效的媒体中转帧")
	}
	if n >= len(p) {
		return 0, errors.New("媒体中转帧过大")
	}
	c.SetReadDeadline(time.Now().Add(10 * time.Second))
	_, err := io.ReadFull(c.Conn, p[4:n])
	return n, err
}
