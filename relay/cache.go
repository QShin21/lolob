package main

import (
	"container/list"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

const cacheLimit = 64 << 20

type asset struct {
	key          string
	headers      map[string]string
	body         [][]byte
	size, charge int
	readers      int
	evicted      bool
}

type assetCache struct {
	mu    sync.Mutex
	used  int
	lru   list.List
	index map[string]*list.Element
}

func (c *assetCache) get(key string) *asset {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el := c.index[key]; el != nil {
		c.lru.MoveToFront(el)
		a := el.Value.(*asset)
		a.readers++
		return a
	}
	return nil
}

// 已淘汰的内容仍可能被慢客户端引用，最后一次写完后才能归还预算。
func (c *assetCache) release(a *asset) {
	c.mu.Lock()
	defer c.mu.Unlock()
	a.readers--
	if a.readers == 0 && a.evicted {
		c.used -= a.charge
	}
}

// 未完成的响应也占用缓存预算，防止多个并行下载各自暂存 64 MiB。
func (c *assetCache) reserve(a *asset, n int) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if a.charge+n > cacheLimit {
		return false
	}
	for c.used+n > cacheLimit {
		el := c.lru.Back()
		if el == nil {
			return false
		}
		victim := c.lru.Remove(el).(*asset)
		delete(c.index, victim.key)
		victim.evicted = true
		if victim.readers == 0 {
			c.used -= victim.charge
		}
	}
	a.charge += n
	c.used += n
	return true
}

func (c *assetCache) finish(a *asset, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !ok || c.index[a.key] != nil {
		c.used -= a.charge
		return
	}
	if c.index == nil {
		c.index = make(map[string]*list.Element)
	}
	c.index[a.key] = c.lru.PushFront(a)
}

func encoding(raw string) string {
	q := map[string]float64{}
	for _, v := range strings.Split(strings.ToLower(raw), ",") {
		name, param, set := strings.Cut(v, ";")
		weight := 1.0
		if set {
			weight, _ = strconv.ParseFloat(strings.TrimPrefix(strings.TrimSpace(param), "q="), 64)
		}
		q[strings.TrimSpace(name)] = weight
	}
	best, weight := "identity", q["identity"]
	for _, name := range []string{"br", "gzip"} {
		w, ok := q[name]
		if !ok {
			w = q["*"]
		}
		if w > 0 && (w > weight || w == weight && best == "identity") {
			best, weight = name, w
		}
	}
	return best
}

func assetKey(r *http.Request) string {
	if r.Method != "GET" || !strings.HasPrefix(r.URL.EscapedPath(), "/assets/") || r.Header.Get("Range") != "" || r.Header.Get("If-None-Match") != "" {
		return ""
	}
	return r.URL.EscapedPath() + "\n" + encoding(r.Header.Get("Accept-Encoding"))
}

func canCache(h *responseHead, key string) bool {
	if key == "" || h.Status != 200 || h.Headers["Content-Range"] != "" {
		return false
	}
	if enc := strings.ToLower(h.Headers["Content-Encoding"]); enc != "" && enc != "identity" && !strings.HasSuffix(key, "\n"+enc) {
		return false
	}
	immutable := false
	for _, d := range strings.Split(strings.ToLower(h.Headers["Cache-Control"]), ",") {
		switch strings.TrimSpace(d) {
		case "immutable":
			immutable = true
		case "no-store", "private", "no-cache":
			return false
		}
	}
	return immutable
}
