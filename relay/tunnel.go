package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

const (
	openFrame byte = iota + 1
	headFrame
	dataFrame
	textFrame
	endFrame
	windowFrame
	initialCredit = 256 << 10
	maxText       = 1 << 20
)

type responseHead struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
}

type closeInfo struct {
	Code   int    `json:"code"`
	Reason string `json:"reason"`
}

func (c closeInfo) payload() []byte { b, _ := json.Marshal(c); return b }
func (c closeInfo) valid() bool {
	return len(c.Reason) <= 123 && (c.Code >= 1000 && c.Code <= 1003 || c.Code >= 1007 && c.Code <= 1014 || c.Code >= 3000 && c.Code <= 4999)
}

type message struct {
	kind  byte
	data  []byte
	head  *responseHead
	close closeInfo
}

type stream struct {
	host   *host
	id     uint32
	ws     bool
	ctx    context.Context
	cancel context.CancelFunc
	inbox  chan message
	credit atomic.Int64
	// 只有隧道读取循环改变收包顺序。
	headed, ended bool
}

type host struct {
	conn     *websocket.Conn
	ctx      context.Context
	stop     context.CancelFunc
	out      chan []byte
	buffered atomic.Int64
	mu       sync.Mutex
	streams  map[uint32]*stream
	last     uint32
	online   atomic.Int32
	cache    assetCache
}

func newHost(c *websocket.Conn) *host {
	ctx, stop := context.WithCancel(context.Background())
	return &host{conn: c, ctx: ctx, stop: stop, out: make(chan []byte, 4096), streams: make(map[uint32]*stream)}
}

func (h *host) open(ws bool, b []byte) *stream {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ctx.Err() != nil || h.last == ^uint32(0) || len(h.streams) >= 512 {
		return nil
	}
	h.last++
	ctx, cancel := context.WithCancel(h.ctx)
	s := &stream{host: h, id: h.last, ws: ws, ctx: ctx, cancel: cancel, inbox: make(chan message, 256)}
	s.credit.Store(initialCredit)
	if !s.send(openFrame, b) {
		cancel()
		return nil
	}
	h.streams[s.id] = s
	return s
}

func (s *stream) detach() {
	s.cancel()
	s.host.mu.Lock()
	delete(s.host.streams, s.id)
	s.host.mu.Unlock()
}

func (s *stream) send(kind byte, b []byte) bool {
	h := s.host
	if h.ctx.Err() != nil {
		return false
	}
	n := int64(len(b) + 5)
	if h.buffered.Add(n) <= 16<<20 {
		p := make([]byte, n)
		p[0] = kind
		binary.BigEndian.PutUint32(p[1:], s.id)
		copy(p[5:], b)
		select {
		case h.out <- p:
			return true
		default:
		}
	}
	h.buffered.Add(-n)
	// 控制帧不能静默丢失，否则另一端会永久保留这个流。
	if kind == endFrame {
		h.conn.CloseNow()
	}
	return false
}

func (s *stream) refund(n int) bool {
	if n == 0 {
		return true
	}
	var p [4]byte
	binary.BigEndian.PutUint32(p[:], uint32(n))
	s.credit.Add(int64(n))
	return s.send(windowFrame, p[:])
}

func (h *host) writeLoop() {
	for {
		select {
		case <-h.ctx.Done():
			return
		case p := <-h.out:
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			err := h.conn.Write(ctx, websocket.MessageBinary, p)
			cancel()
			h.buffered.Add(-int64(len(p)))
			if err != nil {
				h.conn.CloseNow()
				return
			}
		}
	}
}

func keepAlive(ctx context.Context, c *websocket.Conn, interval time.Duration) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			deadline, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.Ping(deadline)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					c.CloseNow()
				}
				return
			}
		}
	}
}

func (h *host) serve() {
	defer h.conn.CloseNow()
	defer h.stop()
	h.conn.SetReadLimit(maxText + 5)
	go h.writeLoop()
	go keepAlive(h.ctx, h.conn, 15*time.Second)
	for {
		typ, b, err := h.conn.Read(context.Background())
		if err != nil {
			return
		}
		// 替换连接时由发起替换的一方完成 4000 关闭握手。
		if h.ctx.Err() != nil {
			continue
		}
		if typ != websocket.MessageBinary || !h.receive(b) {
			h.stop()
			h.conn.Close(websocket.StatusProtocolError, "隧道帧格式错误")
			return
		}
	}
}

func (h *host) receive(b []byte) bool {
	if len(b) < 5 || b[0] < headFrame || b[0] > endFrame {
		return false
	}
	id := binary.BigEndian.Uint32(b[1:])
	h.mu.Lock()
	s, last := h.streams[id], h.last
	h.mu.Unlock()
	if id == 0 || id > last {
		return false
	}
	if s == nil || s.ended || s.ctx.Err() != nil {
		return true
	}
	m := message{kind: b[0], data: b[5:]}
	if s.decode(&m) {
		select {
		case s.inbox <- m:
			return true
		default:
		}
	}
	s.cancel()
	return true
}

func (s *stream) decode(m *message) bool {
	p := m.data
	switch m.kind {
	case headFrame:
		if s.headed || len(p) > 64<<10 || !utf8.Valid(p) {
			return false
		}
		var head responseHead
		if json.Unmarshal(p, &head) != nil || head.Headers == nil || head.Status > 599 || (head.Status < 200 && !(s.ws && head.Status == 101)) {
			return false
		}
		if !sanitizeHeaders(&head) {
			return false
		}
		m.head = &head
		s.headed = true
		s.ended = s.ws && head.Status != 101
	case dataFrame, textFrame:
		if !s.headed || (m.kind == textFrame) != s.ws || !s.ws && len(p) > 32<<10 || s.ws && (!utf8.Valid(p) || len(p) > maxText) {
			return false
		}
		// TEXT 不可拆分。超过窗口的单条消息独占整个窗口，写完才可继续。
		n := int64(len(p))
		left := s.credit.Add(-n)
		if left < 0 && !(s.ws && left+n == initialCredit) {
			return false
		}
	case endFrame:
		if !s.headed || !s.ws && len(p) != 0 {
			return false
		}
		if s.ws && (len(p) > 1024 || !utf8.Valid(p) || json.Unmarshal(p, &m.close) != nil || !m.close.valid()) {
			return false
		}
		s.ended = true
	default:
		return false
	}
	return true
}

var headerToken = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")

func sanitizeHeaders(h *responseHead) bool {
	if len(h.Headers) > 256 {
		return false
	}
	clean := map[string]string{}
	for k, v := range h.Headers {
		if !headerToken.MatchString(k) || strings.IndexFunc(v, func(r rune) bool { return r < 32 && r != '\t' || r == 127 }) >= 0 {
			return false
		}
		k = http.CanonicalHeaderKey(k)
		if _, dup := clean[k]; dup {
			return false
		}
		clean[k] = v
	}
	for _, s := range strings.Split(clean["Connection"], ",") {
		delete(clean, http.CanonicalHeaderKey(strings.TrimSpace(s)))
	}
	for _, k := range []string{"Connection", "Keep-Alive", "Proxy-Connection", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade", "Set-Cookie", "Set-Cookie2", "Sec-Websocket-Accept", "Sec-Websocket-Protocol", "Sec-Websocket-Extensions"} {
		delete(clean, k)
	}
	h.Headers = clean
	return true
}
