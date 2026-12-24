package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"testing"
	"time"

	"github.com/pion/transport/v4/vnet"
	"github.com/pion/turn/v4"
)

func TestPublicPeer(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "10.2.3.4", "172.17.0.1", "192.168.0.2", "100.64.1.2", "100.127.255.255", "0.0.0.0", "169.254.169.254", "224.0.0.1", "240.0.0.1", "::", "::1", "::ffff:10.1.1.1", "fe80::2", "fc00::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::"} {
		if publicPeer(netip.MustParseAddr(s)) {
			t.Errorf("不应允许 %s", s)
		}
	}
	for _, s := range []string{"8.8.8.8", "2606:4700:4700::1111"} {
		if !publicPeer(netip.MustParseAddr(s)) {
			t.Errorf("误拒 %s", s)
		}
	}
}

func TestTURN(t *testing.T) {
	c := defaults().Turn
	c.Secret = newKey()
	c.Listen = "127.0.0.1:3478"
	c.TCP = false
	network, err := vnet.NewNet(&vnet.NetConfig{})
	if err != nil {
		t.Fatal(err)
	}
	c.PublicHost = "203.0.113.41"
	c.MaxAllocationsPerUser = 1
	m := newMediaRelay(c)
	m.listenPacket = network.ListenPacket
	if err := m.start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.close)
	addr := c.Listen
	allocate := func(label, secret string, ttl time.Duration, wantOK bool) (*turn.Client, net.PacketConn) {
		t.Helper()
		name, password, err := turn.GenerateLongTermTURNRESTCredentials(secret, label, ttl)
		if err != nil {
			t.Fatal(err)
		}
		conn, err := network.ListenPacket("udp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		client, err := turn.NewClient(&turn.ClientConfig{Net: network, Conn: conn, TURNServerAddr: addr, Username: name, Password: password, RTO: 30 * time.Millisecond})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(client.Close)
		if err := client.Listen(); err != nil {
			t.Fatal(err)
		}
		a, err := client.Allocate()
		if err == nil {
			t.Cleanup(func() { a.Close() })
		}
		if (err == nil) != wantOK {
			t.Fatalf("分配 %s 应成功=%v，结果 %v", label, wantOK, err)
		}
		return client, a
	}
	allocate("expired", c.Secret, -time.Second, false)
	allocate("fake", newKey(), time.Minute, false)
	ca, a := allocate("a", c.Secret, time.Minute, true)
	allocate("a", c.Secret, 2*time.Minute, false)
	if err := ca.CreatePermission(&net.UDPAddr{IP: net.IPv4(10, 0, 0, 1), Port: 1234}); err == nil {
		t.Fatal("私网授权成功")
	}
	if port := a.LocalAddr().(*net.UDPAddr).Port; port < c.MinPort || port > c.MaxPort {
		t.Fatal(port)
	}

	m.cfg.PublicHost = "media.example.com"
	lookup := func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("203.0.113.42")}, nil
	}
	m.resolve(t.Context(), lookup)
	m.resolve(t.Context(), func(context.Context, string, string) ([]netip.Addr, error) { return nil, errors.New("解析失败") })
	cb, b := allocate("b", c.Secret, time.Minute, true)
	if !m.dnsFailed || a.LocalAddr().(*net.UDPAddr).IP.String() != "203.0.113.41" || b.LocalAddr().(*net.UDPAddr).IP.String() != "203.0.113.42" {
		t.Fatal("公网地址未按分配保留")
	}
	if err := ca.CreatePermission(b.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	if err := cb.CreatePermission(a.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	for _, pair := range [][2]net.PacketConn{{a, b}, {b, a}} {
		src, dst := pair[0], pair[1]
		if _, err := src.WriteTo([]byte("观澜"), dst.LocalAddr()); err != nil {
			t.Fatal(err)
		}
		dst.SetReadDeadline(time.Now().Add(2 * time.Second))
		buf := make([]byte, 64)
		n, remote, err := dst.ReadFrom(buf)
		if err != nil || string(buf[:n]) != "观澜" || remote.String() != src.LocalAddr().String() {
			t.Fatalf("同机转发失败 %v %v", remote, err)
		}
	}
	if m.up.Load() != 12 || m.down.Load() != 12 || m.server.AllocationCount() != 2 {
		t.Fatal("分配或流量统计错误")
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for m.server.AllocationCount() > 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	allocate("a", c.Secret, time.Minute, true)
}

func TestQuotaRelease(t *testing.T) {
	q := newQuota(turnConfig{MinPort: 50000, MaxPort: 50000, MaxAllocationsPerUser: 2})
	a, b := &net.UDPAddr{Port: 1}, &net.UDPAddr{Port: 2}
	if !q.reserve("1:a", realm, a) || q.reserve("2:b", realm, b) {
		t.Fatal("总配额未生效")
	}
	q.release(a, true)
	if !q.reserve("2:b", realm, b) {
		t.Fatal("失败后的预占额度没有释放")
	}
}

func TestTURNFrameLengths(t *testing.T) {
	for _, test := range []struct {
		data []byte
		want int
	}{
		{append([]byte{0, 1, 0, 0}, make([]byte, 16)...), 20},
		{[]byte{64, 1, 0, 5, 1, 2, 3, 4, 5, 0, 0, 0}, 12},
		{[]byte{0, 1, 255, 255}, 0},
		{[]byte{64, 1, 255, 255}, 0},
	} {
		a, b := net.Pipe()
		conn := turnConn{&trackedConn{Conn: a}}
		go func() { defer b.Close(); b.Write(test.data[:2]); b.Write(test.data[2:]) }()
		n, err := conn.Read(make([]byte, 1600))
		a.Close()
		if n != test.want || (err != nil) != (test.want == 0) {
			t.Fatal("错误的媒体帧长度", n, err)
		}
	}
}
