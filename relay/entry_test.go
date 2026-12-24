package main

import (
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestVisitor(t *testing.T) {
	e := newEntry(defaults().Entry)
	for _, test := range []struct{ peer, chain, want string }{
		{"192.0.2.100", "8.8.8.8", "192.0.2.100"},
		{"127.0.0.1", "8.8.8.8, 192.0.2.100, 127.0.0.1", "192.0.2.100"},
		{"127.0.0.1", "8.8.8.8, bad", "127.0.0.1"},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = test.peer + ":443"
		r.Header.Set("X-Forwarded-For", test.chain)
		if got := e.visitor(r); got != test.want {
			t.Errorf("访问者 IP %s，应为 %s", got, test.want)
		}
	}
}

func TestRoutes(t *testing.T) {
	c := defaults().Entry
	c.HostKey = newKey()
	e := newEntry(c)
	req := func(method, path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set("Accept", "text/html")
		e.ServeHTTP(w, r)
		return w
	}
	if w := req("GET", "/healthz"); w.Code != 200 || w.Body.String() != "ok" {
		t.Fatal(w)
	}
	if w := req("GET", "/r/"); w.Code != 503 || !strings.Contains(w.Body.String(), "主控端暂未在线") || !strings.Contains(w.Body.String(), `content="5"`) {
		t.Fatal(w)
	}
	if req("POST", "/").Code != 405 || req("GET", "/_guanlan/secret").Code != 404 {
		t.Fatal("路径限制无效")
	}
	for range 10 {
		if req("GET", "/_guanlan/host").Code != 401 {
			t.Fatal("鉴权失败次数提前耗尽")
		}
	}
	if req("GET", "/_guanlan/host").Code != 429 {
		t.Fatal("无鉴权限速")
	}
	e.current = newHost(nil)
	defer e.current.stop()
	e.active["192.0.2.1"] = 64
	if req("GET", "/").Code != 429 {
		t.Fatal("单 IP 上限失效")
	}
	e.total = 512
	e.active = nil
	if req("GET", "/").Code != 429 {
		t.Fatal("全局上限失效")
	}
	var limit minuteLimit
	for range 120 {
		if !limit.allow("ip", 120) {
			t.Fatal("过早限速")
		}
	}
	if limit.allow("ip", 120) || !limit.allow("other", 120) {
		t.Fatal("限速未按 IP 隔离")
	}
}

func frame(kind byte, id uint32, p []byte) []byte {
	b := make([]byte, 5)
	b[0] = kind
	binary.BigEndian.PutUint32(b[1:], id)
	return append(b, p...)
}

func nextFrame(t *testing.T, h *host) []byte {
	t.Helper()
	select {
	case b := <-h.out:
		return b
	case <-time.After(time.Second):
		t.Fatal("未收到隧道帧")
		return nil
	}
}

func TestForwardingCache(t *testing.T) {
	e := newEntry(entryConfig{})
	h := newHost(nil)
	e.current = h
	defer h.stop()
	r := httptest.NewRequest("GET", "/assets/main.js?secret=1", nil)
	r.Header = http.Header{"Authorization": {"secret"}, "Cookie": {"secret"}, "Accept-Encoding": {"gzip, br"}, "User-Agent": {"test"}}
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { defer close(done); e.ServeHTTP(w, r) }()
	open := nextFrame(t, h)
	var req struct {
		Kind, Method, Path, Query, IP string
		Headers                       map[string]string
	}
	if open[0] != openFrame || binary.BigEndian.Uint32(open[1:]) != 1 || json.Unmarshal(open[5:], &req) != nil || req.Kind != "http" || req.Query != "secret=1" || req.Path != "/assets/main.js" || len(req.Headers) != 3 || req.Headers["user-agent"] != "test" {
		t.Fatal("请求头或路径错误")
	}
	head := []byte(`{"status":200,"headers":{"cache-control":"public, immutable","connection":"x-private","x-private":"bad","set-cookie":"bad","content-type":"text/plain"}}`)
	h.receive(frame(headFrame, 1, head))
	h.receive(frame(dataFrame, 1, []byte("abc")))
	window := nextFrame(t, h)
	if window[0] != windowFrame || binary.BigEndian.Uint32(window[5:]) != 3 {
		t.Fatal("返还额度错误")
	}
	h.receive(frame(endFrame, 1, nil))
	h.receive(frame(dataFrame, 1, []byte("extra")))
	<-done
	if w.Code != 200 || w.Body.String() != "abc" || w.Header().Get("X-Private") != "" || w.Header().Get("Connection") != "" || w.Header().Get("Set-Cookie") != "" {
		t.Fatal(w)
	}
	r.Header.Set("Accept-Encoding", "br")
	r.URL.RawQuery = ""
	if a := h.cache.get(assetKey(r)); a == nil {
		t.Fatal("未缓存")
	} else {
		h.cache.release(a)
	}
	w = httptest.NewRecorder()
	e.ServeHTTP(w, r)
	if w.Body.String() != "abc" || len(h.out) != 0 {
		t.Fatal("缓存未命中")
	}
	for _, v := range []string{"gzip", "identity", "br;q=0, gzip"} {
		r.Header.Set("Accept-Encoding", v)
		if h.cache.get(assetKey(r)) != nil {
			t.Fatal("错误混用压缩版本")
		}
	}
}

func TestTunnelBoundaries(t *testing.T) {
	h := newHost(nil)
	defer h.stop()
	bad := h.open(false, nil)
	good := h.open(true, nil)
	if h.receive([]byte{1}) || h.receive(frame(headFrame, 0, nil)) || h.receive(frame(dataFrame, 3, nil)) {
		t.Fatal("损坏的帧未关闭隧道")
	}
	h.receive(frame(headFrame, bad.id, []byte(`{"status":200,"headers":{}}`)))
	for range 9 {
		h.receive(frame(dataFrame, bad.id, make([]byte, 32768)))
	}
	if bad.ctx.Err() == nil || good.ctx.Err() != nil {
		t.Fatal("超额未隔离")
	}
	h.receive(frame(headFrame, good.id, []byte(`{"status":101,"headers":{}}`)))
	h.receive(frame(textFrame, good.id, make([]byte, maxText)))
	if good.ctx.Err() != nil || good.credit.Load() != initialCredit-maxText {
		t.Fatal("大文本被截断")
	}
	good.refund(maxText)
	h.receive(frame(textFrame, good.id, []byte{0xff}))
	if good.ctx.Err() == nil || h.ctx.Err() != nil {
		t.Fatal("无效 UTF-8 没有按流拒绝")
	}
	for _, p := range []string{`{`, `{"status":103,"headers":{}}`, `{"status":200,"headers":{"bad":"\r\n"}}`, `{"status":200,"headers":{"invalid field":"x"}}`} {
		s := h.open(false, nil)
		if !h.receive(frame(headFrame, s.id, []byte(p))) || s.ctx.Err() == nil {
			t.Fatal("异常响应头未隔离")
		}
	}
}

func TestCacheBudget(t *testing.T) {
	var c assetCache
	for _, key := range []string{"a", "b", "c"} {
		a := &asset{key: key}
		if !c.reserve(a, cacheLimit/2) {
			t.Fatal("预留失败")
		}
		c.finish(a, true)
		if key == "b" {
			c.release(c.get("a"))
		}
	}
	if c.get("b") != nil || c.get("a") == nil || c.get("c") == nil || c.used != cacheLimit {
		t.Fatal("没有按最近使用时间淘汰")
	}
}

func TestSlowCacheReader(t *testing.T) {
	var c assetCache
	a := &asset{key: "a"}
	if !c.reserve(a, cacheLimit) {
		t.Fatal("缓存预留失败")
	}
	c.finish(a, true)
	pinned := c.get(a.key)
	b := &asset{key: "b"}
	if c.reserve(b, 1) {
		t.Fatal("慢客户端仍在读取，缓存预算被过早归还")
	}
	c.release(pinned)
	if !c.reserve(b, cacheLimit) {
		t.Fatal("读取完成后未释放缓存预算")
	}
	c.finish(b, false)
	if c.used != 0 {
		t.Fatal("未完成的响应仍占用预算")
	}
}
