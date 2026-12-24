package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"math/rand/v2"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v4"
)

const realm = "guanlan"

func turnAuth(secret string) turn.AuthHandler {
	return func(name, r string, _ net.Addr) ([]byte, bool) {
		expiry, label, ok := strings.Cut(name, ":")
		unix, err := strconv.ParseInt(expiry, 10, 64)
		if r != realm || !ok || label == "" || len(name) > 512 || err != nil || unix <= time.Now().Unix() {
			return nil, false
		}
		mac := hmac.New(sha1.New, []byte(secret))
		mac.Write([]byte(name))
		password := base64.StdEncoding.EncodeToString(mac.Sum(nil))
		return turn.GenerateAuthKey(name, r, password), true
	}
}

var specialNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

func publicPeer(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.Is6() && !netip.MustParsePrefix("2000::/3").Contains(addr) {
		return false
	}
	for _, p := range specialNetworks {
		if p.Contains(addr) {
			return false
		}
	}
	return true
}

type mediaRelay struct {
	listenPacket func(string, string) (net.PacketConn, error)
	cfg          turnConfig
	server       *turn.Server
	tcp          *limitedListener
	mu           sync.RWMutex
	public       netip.Addr
	dnsFailed    bool
	ports        map[int]netip.Addr
	up, down     atomic.Uint64
}

func newMediaRelay(c turnConfig) *mediaRelay {
	return &mediaRelay{cfg: c, listenPacket: net.ListenPacket, ports: make(map[int]netip.Addr)}
}

type lookupFunc func(context.Context, string, string) ([]netip.Addr, error)

func (m *mediaRelay) resolve(ctx context.Context, lookup lookupFunc) {
	ip, err := netip.ParseAddr(m.cfg.PublicHost)
	if err != nil {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		ips, e := lookup(ctx, "ip4", m.cfg.PublicHost)
		if e == nil && len(ips) > 0 {
			ip = ips[0]
		}
	}
	ip = ip.Unmap()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.dnsFailed = !ip.Is4() || ip.IsUnspecified() || ip.IsMulticast()
	if !m.dnsFailed {
		m.public = ip
	}
}

func (m *mediaRelay) refresh(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.resolve(ctx, net.DefaultResolver.LookupNetIP)
		}
	}
}

func (m *mediaRelay) Validate() error {
	if m.cfg.MinPort < 1 || m.cfg.MaxPort < m.cfg.MinPort || m.cfg.MaxPort > 65535 {
		return errors.New("中继端口范围无效")
	}
	return nil
}

func (m *mediaRelay) AllocateConn(string, int) (net.Conn, net.Addr, error) {
	return nil, nil, errors.New("仅支持 UDP 媒体分配")
}

func (m *mediaRelay) AllocatePacketConn(_ string, port int) (net.PacketConn, net.Addr, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.public.IsValid() {
		return nil, nil, errors.New("公网地址未解析")
	}
	first, last := m.cfg.MinPort, m.cfg.MaxPort
	if port != 0 {
		if port < first || port > last {
			return nil, nil, errors.New("端口越界")
		}
		first, last = port, port
	}
	count := last - first + 1
	start := rand.IntN(count)
	for i := range count {
		p := first + (start+i)%count
		if _, busy := m.ports[p]; busy {
			continue
		}
		c, err := m.listenPacket("udp4", "0.0.0.0:"+strconv.Itoa(p))
		if err != nil {
			continue
		}
		m.ports[p] = m.public
		addr := &net.UDPAddr{IP: m.public.AsSlice(), Port: p}
		return &mediaSocket{PacketConn: c, relay: m, port: p}, addr, nil
	}
	return nil, nil, errors.New("可用中继端口不足")
}

type mediaSocket struct {
	net.PacketConn
	relay *mediaRelay
	port  int
	once  sync.Once
}

func (s *mediaSocket) Close() error {
	var err error
	s.once.Do(func() {
		s.relay.mu.Lock()
		defer s.relay.mu.Unlock()
		err = s.PacketConn.Close()
		delete(s.relay.ports, s.port)
	})
	return err
}

func (m *mediaRelay) portAddress(port int) netip.Addr {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.ports[port]
}

func (m *mediaRelay) allows(ip netip.Addr) bool {
	if publicPeer(ip) || m.cfg.AllowPrivatePeers {
		return true
	}
	// TURN 授权阶段只有 IP，实际发包时还要验证端口归属。
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, assigned := range m.ports {
		if ip == assigned {
			return true
		}
	}
	return false
}

func (s *mediaSocket) WriteTo(b []byte, dst net.Addr) (int, error) {
	a, ok := dst.(*net.UDPAddr)
	if !ok || a.Port < 1 || a.Port > 65535 {
		return 0, errors.New("无效的媒体对端")
	}
	ip := a.AddrPort().Addr().Unmap()
	if !ip.Is4() {
		return 0, errors.New("此分配仅支持 IPv4 对端")
	}
	if s.relay.portAddress(a.Port) == ip {
		a = &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: a.Port}
	} else if !s.relay.cfg.AllowPrivatePeers && !publicPeer(ip) {
		return 0, errors.New("禁止访问内网")
	}
	n, err := s.PacketConn.WriteTo(b, a)
	s.relay.up.Add(uint64(n))
	return n, err
}

func (s *mediaSocket) ReadFrom(b []byte) (int, net.Addr, error) {
	for {
		n, src, err := s.PacketConn.ReadFrom(b)
		if err != nil {
			return 0, nil, err
		}
		a, ok := src.(*net.UDPAddr)
		if !ok {
			continue
		}
		ip := a.AddrPort().Addr().Unmap()
		if assigned := s.relay.portAddress(a.Port); ip == netip.AddrFrom4([4]byte{127, 0, 0, 1}) && assigned.IsValid() {
			a = &net.UDPAddr{IP: assigned.AsSlice(), Port: a.Port}
		} else if !s.relay.cfg.AllowPrivatePeers && !publicPeer(ip) {
			continue
		}
		s.relay.down.Add(uint64(n))
		return n, a, nil
	}
}

func (m *mediaRelay) start(ctx context.Context) error {
	if m.cfg.AllowPrivatePeers {
		log.Print("【严重警告】已允许访问内网对端，仅供隔离测试，禁止公网部署！")
	}
	m.resolve(ctx, net.DefaultResolver.LookupNetIP)
	udp, err := m.listenPacket("udp4", m.cfg.Listen)
	if err != nil {
		return errors.New("媒体中转 UDP 端口绑定失败")
	}
	q := newQuota(m.cfg)
	permit := func(src net.Addr, ip net.IP) bool {
		a, ok := netip.AddrFromSlice(ip)
		return ok && q.room(src) && m.allows(a.Unmap())
	}
	config := turn.ServerConfig{
		Realm: realm, AuthHandler: turnAuth(m.cfg.Secret), QuotaHandler: q.reserve, EventHandler: q.events(),
		LoggerFactory:     &logging.DefaultLoggerFactory{Writer: io.Discard},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: udp, RelayAddressGenerator: m, PermissionHandler: permit}},
	}
	if m.cfg.TCP {
		l, err := net.Listen("tcp4", udp.LocalAddr().String())
		if err != nil {
			udp.Close()
			return errors.New("媒体中转 TCP 端口绑定失败")
		}
		m.tcp = limitListener(l, 512, true)
		config.ListenerConfigs = []turn.ListenerConfig{{Listener: m.tcp, RelayAddressGenerator: m, PermissionHandler: permit}}
	}
	m.server, err = turn.NewServer(config)
	if err != nil {
		udp.Close()
		if m.tcp != nil {
			m.tcp.Close()
		}
		return errors.New("媒体中转启动失败")
	}
	if net.ParseIP(m.cfg.PublicHost) == nil {
		go m.refresh(ctx)
	}
	return nil
}

func (m *mediaRelay) close() {
	m.server.Close()
	if m.tcp != nil {
		m.tcp.disconnect()
	}
}
