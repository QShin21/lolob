package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

const hostProtocol = "guanlan-host.1"

var assetKeyValue = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

const offlinePage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>主控端暂未在线</title><style>:root{color-scheme:light dark}body{font:18px/1.7 system-ui;margin:20vh auto;padding:24px;max-width:32em}h1{font-size:1.6em}</style><h1>主控端暂未在线</h1><p>请等待主控端启动远端协作。本页会自动重试。</p></html>`

type minuteLimit struct {
	mu    sync.Mutex
	next  time.Time
	times map[string][]time.Time
}

func (l *minuteLimit) allow(ip string, max int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-time.Minute)
	if l.times == nil {
		l.times = make(map[string][]time.Time)
	}
	if now.After(l.next) {
		for k, v := range l.times {
			if v[len(v)-1].Before(cutoff) {
				delete(l.times, k)
			}
		}
		l.next = now.Add(5 * time.Second)
	}
	v := l.times[ip]
	if len(v) == 0 && len(l.times) >= 8192 {
		return false
	}
	for len(v) > 0 && v[0].Before(cutoff) {
		v = v[1:]
	}
	if len(v) >= max {
		return false
	}
	l.times[ip] = append(v, now)
	return true
}

type entry struct {
	key             string
	trusted         []netip.Prefix
	failures, opens minuteLimit
	mu              sync.Mutex
	current         *host
	active          map[string]int
	total           int
	stopped         bool
}

func newEntry(c entryConfig) *entry {
	e := &entry{key: c.HostKey, active: make(map[string]int)}
	for _, s := range c.TrustProxy {
		if p, err := netip.ParsePrefix(s); err == nil {
			e.trusted = append(e.trusted, p)
		}
	}
	return e
}

func (e *entry) trustedIP(ip netip.Addr) bool {
	for _, p := range e.trusted {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

func (e *entry) visitor(r *http.Request) string {
	addr, _, _ := net.SplitHostPort(r.RemoteAddr)
	remote, _ := netip.ParseAddr(addr)
	remote = remote.Unmap()
	if e.trustedIP(remote) {
		chain := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		for i := len(chain) - 1; i >= 0; i-- {
			ip, err := netip.ParseAddr(strings.TrimSpace(chain[i]))
			if err != nil || ip.Zone() != "" {
				break
			}
			if !e.trustedIP(ip.Unmap()) {
				return ip.Unmap().String()
			}
		}
	}
	return remote.String()
}

func (e *entry) shutdown() {
	e.mu.Lock()
	e.stopped = true
	h := e.current
	e.current = nil
	e.mu.Unlock()
	if h != nil {
		h.stop()
		h.conn.CloseNow()
	}
}

func (e *entry) connect(w http.ResponseWriter, r *http.Request, ip string) {
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+e.key)) != 1 {
		if !e.failures.allow(ip, 10) {
			http.Error(w, "尝试次数过多", 429)
		} else {
			http.Error(w, "密钥错误", 401)
		}
		return
	}
	protocols := strings.Split(strings.Join(r.Header.Values("Sec-WebSocket-Protocol"), ","), ",")
	if !slices.ContainsFunc(protocols, func(s string) bool { return strings.TrimSpace(s) == hostProtocol }) {
		http.Error(w, "隧道协议不匹配", 400)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{hostProtocol}, CompressionMode: websocket.CompressionNoContextTakeover, CompressionThreshold: 1024})
	if err != nil {
		return
	}
	h := newHost(conn)
	e.mu.Lock()
	if e.stopped || conn.Subprotocol() != hostProtocol {
		e.mu.Unlock()
		conn.CloseNow()
		return
	}
	old := e.current
	e.current = h
	e.mu.Unlock()
	if old != nil {
		old.stop()
		go old.conn.Close(4000, "已有新的主控端连接")
	}
	h.serve()
	e.mu.Lock()
	if e.current == h {
		e.current = nil
	}
	e.mu.Unlock()
}

func (e *entry) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if r.Method == "GET" && path == "/healthz" {
		io.WriteString(w, "ok")
		return
	}
	ip := e.visitor(r)
	if path == "/_guanlan/host" && r.Method == "GET" {
		e.connect(w, r, ip)
		return
	}
	if strings.HasPrefix(path, "/_guanlan/") {
		http.Error(w, "未找到", 404)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "不支持此方法", 405)
		return
	}
	ws := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	if ws && r.Method != "GET" || !strings.HasPrefix(path, "/") || r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		http.Error(w, "请求格式错误", 400)
		return
	}
	if ws && !e.opens.allow(ip, 120) {
		http.Error(w, "连接过于频繁", 429)
		return
	}

	e.mu.Lock()
	h := e.current
	if h == nil || h.ctx.Err() != nil {
		e.mu.Unlock()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Retry-After", "5")
		if strings.Contains(strings.ToLower(r.Header.Get("Accept")), "html") {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(503)
			io.WriteString(w, offlinePage)
		} else {
			http.Error(w, "主控端暂未在线", 503)
		}
		return
	}
	if e.total >= 512 || e.active[ip] >= 64 {
		e.mu.Unlock()
		http.Error(w, "连接数过多", 429)
		return
	}
	e.active[ip]++
	e.total++
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		e.total--
		e.active[ip]--
		if e.active[ip] == 0 {
			delete(e.active, ip)
		}
		e.mu.Unlock()
	}()

	kind, key := "http", ""
	if ws {
		kind = "ws"
	} else {
		key = assetKey(r)
		if a := h.cache.get(key); a != nil {
			defer h.cache.release(a)
			copyHeaders(w, a.headers)
			w.Header().Set("Content-Length", strconv.Itoa(a.size))
			// 逐块续期。入口带宽小，多人同时打开时整份资源可能超过一次写入的总时限。
			ctl := http.NewResponseController(w)
			for _, b := range a.body {
				if h.ctx.Err() != nil {
					panic(http.ErrAbortHandler)
				}
				ctl.SetWriteDeadline(time.Now().Add(30 * time.Second))
				if _, err := w.Write(b); err != nil {
					return
				}
			}
			return
		}
	}
	headers := map[string]string{"host": r.Host}
	for _, k := range []string{"accept", "accept-encoding", "accept-language", "user-agent", "if-none-match", "range", "origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"} {
		if v := r.Header.Values(k); len(v) > 0 {
			headers[k] = strings.Join(v, ", ")
		}
	}
	// 图片请求带不了自定义头，取图码由网页写进 cookie。只转交这一个值，其余 cookie 不出本机。
	if c, err := r.Cookie("guanlan_k"); !ws && err == nil && assetKeyValue.MatchString(c.Value) {
		headers["x-guanlan-key"] = c.Value
	}
	b, _ := json.Marshal(map[string]any{"kind": kind, "method": r.Method, "path": r.URL.EscapedPath(), "query": r.URL.RawQuery, "headers": headers, "ip": ip})
	if len(b) > 64<<10 {
		http.Error(w, "请求头过大", 431)
		return
	}
	s := h.open(ws, b)
	if s == nil {
		http.Error(w, "隧道繁忙", 503)
		return
	}
	defer s.detach()
	timer := time.NewTimer(20 * time.Second)
	defer timer.Stop()
	select {
	case <-r.Context().Done():
		s.abort()
		return
	case <-timer.C:
		s.abort()
		http.Error(w, "主控端响应超时", 504)
	case <-s.ctx.Done():
		s.abort()
		http.Error(w, "隧道已断开", 502)
	case m := <-s.inbox:
		head := m.head
		copyHeaders(w, head.Headers)
		if !ws {
			s.httpResponse(w, r, head, key, len(m.data))
			return
		}
		if head.Status != 101 {
			w.Header().Del("Content-Length")
			w.WriteHeader(head.Status)
			return
		}
		w.Header().Del("Content-Length")
		s.socket(w, r)
	}
}

func copyHeaders(w http.ResponseWriter, headers map[string]string) {
	for k, v := range headers {
		w.Header().Set(k, v)
	}
}

func (s *stream) abort() {
	var b []byte
	if s.ws {
		b = closeInfo{1011, "转发中断"}.payload()
	}
	s.send(endFrame, b)
}

func (s *stream) httpResponse(w http.ResponseWriter, r *http.Request, head *responseHead, key string, headerSize int) {
	cache := &s.host.cache
	var a *asset
	complete := false
	defer func() {
		if a != nil {
			cache.finish(a, complete)
		}
		if !complete {
			s.abort()
		}
	}()
	if canCache(head, key) {
		a = &asset{key: key, headers: head.Headers}
		if !cache.reserve(a, len(key)+headerSize+512) {
			a = nil
		}
	}
	w.WriteHeader(head.Status)
	ctl := http.NewResponseController(w)
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.ctx.Done():
			panic(http.ErrAbortHandler)
		case <-time.After(45 * time.Second):
			panic(http.ErrAbortHandler)
		case m := <-s.inbox:
			if m.kind == endFrame {
				if a != nil {
					if cl, ok := a.headers["Content-Length"]; ok && cl != strconv.Itoa(a.size) {
						cache.finish(a, false)
						a = nil
					}
				}
				complete = true
				return
			}
			if r.Method == "HEAD" {
				panic(http.ErrAbortHandler)
			}
			if len(m.data) == 0 {
				continue
			}
			ctl.SetWriteDeadline(time.Now().Add(30 * time.Second))
			if n, err := w.Write(m.data); err != nil || n != len(m.data) || ctl.Flush() != nil || !s.refund(n) {
				panic(http.ErrAbortHandler)
			}
			if a != nil {
				if !cache.reserve(a, cap(m.data)+32) {
					cache.finish(a, false)
					a = nil
				} else {
					a.body = append(a.body, m.data)
					a.size += len(m.data)
				}
			}
		}
	}
}

func (s *stream) socket(w http.ResponseWriter, r *http.Request) {
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionNoContextTakeover})
	if err != nil {
		s.abort()
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(64 << 10)
	s.host.online.Add(1)
	defer s.host.online.Add(-1)
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	// 隧道结束后仍留出片刻，把已收到的消息送给浏览器。
	writing, stopWriting := context.WithCancel(context.WithoutCancel(ctx))
	defer stopWriting()
	defer context.AfterFunc(ctx, func() { time.AfterFunc(2*time.Second, stopWriting) })()
	closed := make(chan closeInfo, 1)
	go func() { closed <- s.readBrowser(c) }()
	go keepAlive(ctx, c, 20*time.Second)
	for {
		select {
		case <-ctx.Done():
			info := s.drain(writing, c)
			s.abort()
			c.Close(websocket.StatusCode(info.Code), info.Reason)
			return
		case info := <-closed:
			s.send(endFrame, info.payload())
			c.Close(websocket.StatusCode(info.Code), info.Reason)
			return
		case m := <-s.inbox:
			if m.kind == endFrame {
				c.Close(websocket.StatusCode(m.close.Code), m.close.Reason)
				return
			}
			deadline, done := context.WithTimeout(writing, 30*time.Second)
			err := c.Write(deadline, websocket.MessageText, m.data)
			done()
			if err != nil {
				s.abort()
				return
			}
			// 隧道已结束时归还会失败，下一轮由 drain 送完剩余消息。
			s.refund(len(m.data))
		}
	}
}

// drain 送出隧道结束前已到达的消息，返回应使用的关闭码。
func (s *stream) drain(ctx context.Context, c *websocket.Conn) closeInfo {
	for {
		select {
		case m := <-s.inbox:
			if m.kind == endFrame {
				return m.close
			}
			if c.Write(ctx, websocket.MessageText, m.data) != nil {
				return closeInfo{1011, "隧道中断"}
			}
		default:
			return closeInfo{1011, "隧道中断"}
		}
	}
}

func (s *stream) readBrowser(c *websocket.Conn) closeInfo {
	type sample struct {
		at time.Time
		n  int
	}
	var recent []sample
	bytes := 0
	for {
		typ, b, err := c.Read(context.Background())
		if err != nil {
			var ce websocket.CloseError
			if errors.As(err, &ce) {
				info := closeInfo{int(ce.Code), ce.Reason}
				if info.valid() {
					return info
				}
			}
			if errors.Is(err, websocket.ErrMessageTooBig) {
				return closeInfo{1009, "消息过大"}
			}
			return closeInfo{1001, "连接已断开"}
		}
		if typ != websocket.MessageText {
			return closeInfo{1003, "只接受文本"}
		}
		if !utf8.Valid(b) {
			return closeInfo{1007, "文本编码错误"}
		}
		now := time.Now()
		for len(recent) > 0 && now.Sub(recent[0].at) >= time.Second {
			bytes -= recent[0].n
			recent = recent[1:]
		}
		bytes += len(b)
		if len(recent) >= 60 || bytes > 256<<10 {
			return closeInfo{1008, "发送过于频繁"}
		}
		recent = append(recent, sample{now, len(b)})
		if !s.send(textFrame, b) {
			return closeInfo{1013, "隧道繁忙"}
		}
	}
}
