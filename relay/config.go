package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
)

type config struct {
	Version int         `json:"version"`
	Name    string      `json:"name"`
	Entry   entryConfig `json:"entry"`
	Turn    turnConfig  `json:"turn"`
	Status  struct {
		Listen string `json:"listen"`
	} `json:"status"`
}

type entryConfig struct {
	Enabled    bool     `json:"enabled"`
	Listen     string   `json:"listen"`
	PublicURL  string   `json:"publicUrl"`
	HostKey    string   `json:"hostKey"`
	TrustProxy []string `json:"trustProxy"`
	TLSCert    string   `json:"tlsCert"`
	TLSKey     string   `json:"tlsKey"`
}

type turnConfig struct {
	Enabled               bool   `json:"enabled"`
	Listen                string `json:"listen"`
	PublicHost            string `json:"publicHost"`
	Secret                string `json:"secret"`
	MinPort               int    `json:"minPort"`
	MaxPort               int    `json:"maxPort"`
	TCP                   bool   `json:"tcp"`
	MaxAllocationsPerUser int    `json:"maxAllocationsPerUser"`
	AllowPrivatePeers     bool   `json:"allowPrivatePeers,omitempty"`
}

var rawURL = base64.RawURLEncoding

func newKey() string {
	var key [32]byte
	rand.Read(key[:])
	return rawURL.EncodeToString(key[:])
}

func validKey(s string) bool {
	b, err := rawURL.DecodeString(s)
	return err == nil && len(b) == 32 && rawURL.EncodeToString(b) == s
}

func defaults() config {
	c := config{Version: 1,
		Entry: entryConfig{Listen: "127.0.0.1:8790", TrustProxy: []string{"127.0.0.1/32", "::1/128"}},
		Turn:  turnConfig{Listen: ":3478", MinPort: 50000, MaxPort: 50100, TCP: true, MaxAllocationsPerUser: 6}}
	c.Status.Listen = "127.0.0.1:8791"
	return c
}

func (c *config) rotate() {
	if c.Entry.Enabled {
		c.Entry.HostKey = newKey()
	}
	if c.Turn.Enabled {
		c.Turn.Secret = newKey()
	}
}

func (c config) code() string {
	v := map[string]any{"v": 1, "name": c.Name}
	if e := c.Entry; e.Enabled {
		v["entry"] = map[string]string{"url": e.PublicURL, "key": e.HostKey}
	}
	if t := c.Turn; t.Enabled {
		_, port, _ := net.SplitHostPort(t.Listen)
		p, _ := strconv.Atoi(port)
		v["turn"] = map[string]any{"host": t.PublicHost, "port": p, "tcp": t.TCP, "secret": t.Secret}
	}
	b, _ := json.Marshal(v)
	return "GLR1." + rawURL.EncodeToString(b)
}

func validHost(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.Zone() == ""
	}
	if len(host) > 253 || strings.Trim(host, "0123456789.") == "" {
		return false
	}
	for _, s := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		if s == "" || len(s) > 63 || s[0] == '-' || s[len(s)-1] == '-' {
			return false
		}
		for _, r := range s {
			if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

func validListen(s string) bool {
	host, port, err := net.SplitHostPort(s)
	p, e := strconv.ParseUint(port, 10, 16)
	return err == nil && e == nil && p != 0 && (host == "" || validHost(host))
}

func localAddress(s string) bool {
	a, err := netip.ParseAddrPort(s)
	return err == nil && a.Addr().IsLoopback() && a.Addr().Zone() == "" && a.Port() != 0
}

func validEntryURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || !validHost(u.Hostname()) || strings.ContainsAny(raw, "?#") {
		return false
	}
	if u.EscapedPath() != "" && u.EscapedPath() != "/" || strings.HasSuffix(u.Host, ":") || u.Port() != "" && !validListen(u.Host) {
		return false
	}
	local := net.ParseIP(u.Hostname()).IsLoopback() || u.Hostname() == "localhost"
	return u.Scheme == "https" || u.Scheme == "http" && local
}

func (c config) validate() error {
	if c.Version != 1 || !c.Entry.Enabled && !c.Turn.Enabled {
		return errors.New("请检查配置版本及用途")
	}
	if strings.TrimSpace(c.Name) == "" || len([]rune(c.Name)) > 128 || strings.IndexFunc(c.Name, unicode.IsControl) >= 0 {
		return errors.New("请填写有效的机器名称（最多 128 个字符）")
	}
	if !localAddress(c.Status.Listen) {
		return errors.New("状态页只能监听回环地址和有效端口")
	}
	if e := c.Entry; e.Enabled {
		if !validEntryURL(e.PublicURL) {
			return errors.New("入口地址须为 HTTPS 根地址，本机测试可使用回环 HTTP 地址")
		}
		if !validKey(e.HostKey) || !validListen(e.Listen) || (e.TLSKey == "") != (e.TLSCert == "") {
			return errors.New("请检查入口密钥、端口和证书配置")
		}
		for _, s := range e.TrustProxy {
			if _, err := netip.ParsePrefix(s); err != nil {
				return errors.New("可信代理必须使用 CIDR 地址段")
			}
		}
	}
	if t := c.Turn; t.Enabled {
		if !validHost(t.PublicHost) || !validListen(t.Listen) || !validKey(t.Secret) || t.MinPort < 1 || t.MaxPort < t.MinPort || t.MaxPort > 65535 || t.MaxAllocationsPerUser < 1 {
			return errors.New("请检查媒体中转地址、密钥、端口范围和配额")
		}
	}
	return nil
}

func loadConfig(path string) (config, error) {
	c := defaults()
	b, err := os.ReadFile(path)
	if err != nil {
		return c, errors.New("无法读取配置文件，请检查路径和权限")
	}
	c.Version = 0
	if json.Unmarshal(b, &c) != nil {
		return c, errors.New("配置文件格式错误")
	}
	return c, c.validate()
}

func saveConfig(path string, c config, replace bool) error {
	if err := c.validate(); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	var f *os.File
	var err error
	if replace {
		f, err = os.CreateTemp(filepath.Dir(path), ".guanlan-*")
	} else {
		f, err = os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	}
	if os.IsExist(err) {
		return errors.New("配置已存在，确认覆盖请使用 --force")
	}
	if err != nil {
		return errors.New("无法建立配置文件，请检查目录权限")
	}
	_, err = f.Write(append(b, '\n'))
	if e := f.Close(); err == nil {
		err = e
	}
	if replace && err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		os.Remove(f.Name())
		return errors.New("保存配置失败")
	}
	return nil
}
