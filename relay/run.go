package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func run(c config) error {
	if err := c.validate(); err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	d := &dashboard{cfg: c}
	var servers []*http.Server
	var listeners []*limitedListener
	failed := make(chan error, 2)
	start := func(addr string, h http.Handler, limit int, tlsConfig *tls.Config) error {
		l, err := net.Listen("tcp", addr)
		if err != nil {
			return errors.New("监听失败，请检查地址和端口是否被占用")
		}
		listener := limitListener(l, limit, false)
		srv := &http.Server{Handler: h, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, WriteTimeout: 45 * time.Second, MaxHeaderBytes: 32 << 10, ErrorLog: log.New(io.Discard, "", 0)}
		servers = append(servers, srv)
		listeners = append(listeners, listener)
		var active net.Listener = listener
		if tlsConfig != nil {
			active = tls.NewListener(listener, tlsConfig)
		}
		go func() {
			if err := srv.Serve(active); err != nil && !errors.Is(err, http.ErrServerClosed) {
				failed <- errors.New("网页监听异常停止")
			}
		}()
		return nil
	}
	defer func() {
		cancel()
		if d.entry != nil {
			d.entry.shutdown()
		}
		deadline, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		for i, srv := range servers {
			srv.Shutdown(deadline)
			listeners[i].disconnect()
		}
		if d.media != nil && d.media.server != nil {
			d.media.close()
		}
	}()
	if e := c.Entry; e.Enabled {
		var tc *tls.Config
		if e.TLSCert != "" {
			pair, err := tls.LoadX509KeyPair(e.TLSCert, e.TLSKey)
			if err != nil {
				return errors.New("无法加载入口证书或私钥")
			}
			tc = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}
		}
		d.entry = newEntry(e)
		if err := start(e.Listen, d.entry, 1024, tc); err != nil {
			return err
		}
		log.Println("网页入口已监听", e.Listen)
	}
	if t := c.Turn; t.Enabled {
		d.media = newMediaRelay(t)
		d.checks = append(d.checks, samplePorts(t))
		if err := d.media.start(ctx); err != nil {
			return err
		}
		log.Println("媒体中转已监听", t.Listen)
	}
	d.checks = append(d.checks, check{"ok", "所启用的监听端口均已绑定。"})
	if s := sleepCheck(); s != nil {
		d.checks = append(d.checks, *s)
	}
	if err := start(c.Status.Listen, d, 32, nil); err != nil {
		return err
	}
	log.Println("本机状态页 http://" + c.Status.Listen + "/")
	select {
	case <-ctx.Done():
		log.Println("正在停止中转程序")
		return nil
	case err := <-failed:
		return err
	}
}
