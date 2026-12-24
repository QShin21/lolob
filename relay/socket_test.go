package main

import (
	"context"
	"encoding/binary"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type pipeListener struct {
	incoming chan net.Conn
	done     chan struct{}
}

func (l *pipeListener) Addr() net.Addr { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 8790} }
func (l *pipeListener) Close() error   { close(l.done); return nil }
func (l *pipeListener) Accept() (net.Conn, error) {
	select {
	case <-l.done:
		return nil, net.ErrClosed
	case c := <-l.incoming:
		return c, nil
	}
}

func (l *pipeListener) dial(ctx context.Context, _, _ string) (net.Conn, error) {
	a, b := net.Pipe()
	select {
	case l.incoming <- a:
		return b, nil
	case <-ctx.Done():
		a.Close()
		b.Close()
		return nil, ctx.Err()
	}
}

func TestWebSocketTunnel(t *testing.T) {
	e := newEntry(entryConfig{HostKey: newKey()})
	l := &pipeListener{make(chan net.Conn), make(chan struct{})}
	srv := &http.Server{Handler: e}
	go srv.Serve(l)
	defer srv.Close()
	defer e.shutdown()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	client := &http.Client{Transport: &http.Transport{DialContext: l.dial}}
	dial := func(host bool) *websocket.Conn {
		t.Helper()
		path := "/socket"
		opts := &websocket.DialOptions{HTTPClient: client, CompressionMode: websocket.CompressionNoContextTakeover}
		if host {
			path = "/_guanlan/host"
			opts.Subprotocols = []string{hostProtocol}
			opts.HTTPHeader = http.Header{"Authorization": {"Bearer " + e.key}}
		}
		c, _, err := websocket.Dial(ctx, "ws://127.0.0.1"+path, opts)
		if err != nil {
			t.Error(err)
			return nil
		}
		c.SetReadLimit(maxText + 5)
		return c
	}
	host := dial(true)
	if host == nil {
		return
	}
	defer host.CloseNow()
	browserCh := make(chan *websocket.Conn, 1)
	go func() { browserCh <- dial(false) }()
	next := func(kind byte) []byte {
		t.Helper()
		typ, b, err := host.Read(ctx)
		if err != nil || typ != websocket.MessageBinary || len(b) < 5 || b[0] != kind || binary.BigEndian.Uint32(b[1:]) != 1 {
			t.Fatalf("应收到帧 %d，实际 %v，错误 %v", kind, b, err)
		}
		return b[5:]
	}
	next(openFrame)
	if err := host.Write(ctx, websocket.MessageBinary, frame(headFrame, 1, []byte(`{"status":101,"headers":{}}`))); err != nil {
		t.Fatal(err)
	}
	browser := <-browserCh
	if browser == nil {
		return
	}
	defer browser.CloseNow()
	text := strings.Repeat("x", maxText)
	if err := host.Write(ctx, websocket.MessageBinary, frame(textFrame, 1, []byte(text))); err != nil {
		t.Fatal(err)
	}
	typ, b, err := browser.Read(ctx)
	if typ != websocket.MessageText || err != nil || string(b) != text {
		t.Fatal("浏览器未收到完整文本", err)
	}
	if binary.BigEndian.Uint32(next(windowFrame)) != maxText {
		t.Fatal("文本额度错误")
	}
	for i := 0; i < 61; i++ {
		if err := browser.Write(ctx, websocket.MessageText, []byte("hi")); err != nil {
			t.Fatal(err)
		}
		if i < 60 && string(next(textFrame)) != "hi" {
			t.Fatal("消息内容不一致")
		}
	}
	if !strings.Contains(string(next(endFrame)), "1008") {
		t.Fatal("超速未通知主控")
	}
	_, _, err = browser.Read(ctx)
	if websocket.CloseStatus(err) != 1008 {
		t.Fatalf("浏览器关闭码错误 %v", err)
	}
	replacement := dial(true)
	if replacement == nil {
		return
	}
	defer replacement.CloseNow()
	_, _, err = host.Read(ctx)
	if websocket.CloseStatus(err) != 4000 {
		t.Fatalf("旧主控关闭码错误 %v", err)
	}
}
