package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

//go:embed status.html
var statusPage string

type check struct {
	Level  string `json:"level"`
	Detail string `json:"detail"`
}

type report struct {
	Name          string   `json:"name"`
	Roles         []string `json:"roles"`
	HostOnline    bool     `json:"hostOnline"`
	Remotes       int32    `json:"remotes"`
	TurnListening bool     `json:"turnListening"`
	PublicAddress string   `json:"publicAddress"`
	Allocations   int      `json:"allocations"`
	Upload        uint64   `json:"upload"`
	Download      uint64   `json:"download"`
	Checks        []check  `json:"checks"`
	Notice        string   `json:"notice"`
}

type dashboard struct {
	cfg    config
	entry  *entry
	media  *mediaRelay
	checks []check
}

func samplePorts(c turnConfig) check {
	for _, port := range []int{c.MinPort, (c.MaxPort + c.MinPort) / 2, c.MaxPort} {
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: port})
		if err != nil {
			return check{"fail", fmt.Sprintf("中继端口 %d 无法绑定，请检查占用情况。", port)}
		}
		conn.Close()
	}
	return check{"ok", "抽样检查的中继端口均可绑定。"}
}

func (d *dashboard) snapshot() report {
	r := report{Name: d.cfg.Name, Checks: append([]check{}, d.checks...), Notice: "外网可达性请在主控端查看"}
	if e := d.entry; e != nil {
		r.Roles = append(r.Roles, "网页入口")
		e.mu.Lock()
		if h := e.current; h != nil && h.ctx.Err() == nil {
			r.HostOnline = true
			r.Remotes = h.online.Load()
		}
		e.mu.Unlock()
	}
	if m := d.media; m != nil {
		r.Roles = append(r.Roles, "媒体中转")
		r.TurnListening = m.server != nil
		if r.TurnListening {
			r.Allocations = m.server.AllocationCount()
		}
		r.Upload = m.up.Load()
		r.Download = m.down.Load()
		m.mu.RLock()
		if m.public.IsValid() {
			r.PublicAddress = m.public.String()
		}
		switch {
		case !m.public.IsValid():
			r.Checks = append(r.Checks, check{"fail", "尚未解析出公网 IPv4 地址。"})
		case m.dnsFailed:
			r.Checks = append(r.Checks, check{"warn", "解析失败，沿用上次成功的地址。"})
		case !publicPeer(m.public):
			r.Checks = append(r.Checks, check{"warn", "当前地址不属于公网单播地址。"})
		default:
			r.Checks = append(r.Checks, check{"ok", "公网地址解析成功。"})
		}
		m.mu.RUnlock()
	}
	return r
}

func (d *dashboard) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if r.Method != "GET" {
		http.Error(w, "只支持读取", 405)
		return
	}
	switch r.URL.Path {
	case "/":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, statusPage)
	case "/api/status":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		json.NewEncoder(w).Encode(d.snapshot())
	case "/api/code":
		if !localAddress(r.Host) || r.Header.Get("X-Guanlan-Local") != "1" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+r.Host {
			http.Error(w, "拒绝访问", 403)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, d.cfg.code())
	default:
		http.Error(w, "未找到", 404)
	}
}

func printStatus(addr string, asJSON bool) error {
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get("http://" + addr + "/api/status")
	if err != nil {
		return errors.New("无法读取本机状态，请检查中转程序是否运行")
	}
	defer resp.Body.Close()
	var r report
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&r) != nil {
		return errors.New("本机状态格式错误")
	}
	if asJSON {
		b, _ := json.Marshal(r)
		fmt.Println(string(b))
		return nil
	}
	fmt.Printf("%s（%s）\n", r.Name, strings.Join(r.Roles, "、"))
	if r.HostOnline {
		fmt.Printf("主控端在线，远端 %d 个\n", r.Remotes)
	} else if strings.Contains(strings.Join(r.Roles, ""), "入口") {
		fmt.Println("主控端离线")
	}
	if r.TurnListening {
		fmt.Printf("媒体中转监听中，公网地址 %s，活动分配 %d 个，上行 %d 字节，下行 %d 字节\n", r.PublicAddress, r.Allocations, r.Upload, r.Download)
	}
	for _, v := range r.Checks {
		fmt.Println(map[string]string{"ok": "通过", "warn": "注意", "fail": "失败"}[v.Level], v.Detail)
	}
	fmt.Println(r.Notice)
	return nil
}
