package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestConfigAndDashboard(t *testing.T) {
	path := filepath.Join(t.TempDir(), "配置.json")
	args := []string{"init", "--config", path, "--name", "测试机", "--role", "both", "--domain", "ob.example.com"}
	if err := command(args, nil); err != nil {
		t.Fatal(err)
	}
	if err := command(args, nil); err == nil {
		t.Fatal("不应覆盖已有配置")
	}
	c, err := loadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	// Windows 没有权限位，文件沿用所在目录的访问控制。
	if s, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && s.Mode().Perm() != 0600 {
		t.Fatal("配置权限错误")
	}
	d := dashboard{cfg: c, entry: newEntry(c.Entry), media: newMediaRelay(c.Turn)}
	get := func(path, host, header string) (int, string) {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		r.Host = host
		r.Header.Set("X-Guanlan-Local", header)
		d.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	for _, path := range []string{"/", "/api/status"} {
		code, b := get(path, c.Status.Listen, "1")
		if code != 200 || strings.Contains(b, c.Entry.HostKey) || strings.Contains(b, c.Turn.Secret) || strings.Contains(b, c.code()) {
			t.Fatal("页面泄露密钥")
		}
	}
	for _, host := range []string{"localhost:8791", "example.org:8791", "127.0.0.1", "127.0.0.1:0", "127.0.0.1.example.org:8791"} {
		if s, _ := get("/api/code", host, "1"); s != 403 {
			t.Fatal("允许不可信 Host")
		}
	}
	if s, _ := get("/api/code", c.Status.Listen, ""); s != 403 {
		t.Fatal("缺少请求头时允许读取")
	}
	if s, code := get("/api/code", c.Status.Listen, "1"); s != 200 || code != c.code() {
		t.Fatal("本机无法读取连接码")
	}
	prev := c.code()
	c.rotate()
	if prev == c.code() || d.cfg.Entry.HostKey == c.Entry.HostKey || d.cfg.Turn.Secret == c.Turn.Secret {
		t.Fatal("换密钥失败")
	}
	c.Entry.Enabled = false
	b, err := rawURL.DecodeString(strings.TrimPrefix(c.code(), "GLR1."))
	var v map[string]any
	if err != nil || json.Unmarshal(b, &v) != nil || v["entry"] != nil || v["turn"] == nil || v["name"] != "测试机" {
		t.Fatal("连接码包含错误角色")
	}
	c.Status.Listen = "0.0.0.0:8791"
	if c.validate() == nil {
		t.Fatal("状态接口不应允许公网地址")
	}
}
