package main

import (
	"fmt"
	"strconv"
	"strings"
)

func prepareConsole()    {}
func sleepCheck() *check { return nil }
func service(cmd, exe, path string) error {
	if cmd == "uninstall" {
		fmt.Println("执行 sudo systemctl disable --now guanlan-relay，删除 /etc/systemd/system/guanlan-relay.service 后执行 sudo systemctl daemon-reload。")
		return nil
	}
	quote := func(s string) string { return strconv.Quote(strings.NewReplacer("%", "%%", "$", "$$").Replace(s)) }
	fmt.Printf(`将以下内容保存为 /etc/systemd/system/guanlan-relay.service
将 User 改为有权读取配置的普通用户，执行 sudo systemctl daemon-reload 和 sudo systemctl enable --now guanlan-relay

[Unit]
Description=观澜远端协作中转
After=network-online.target
Wants=network-online.target

[Service]
User=guanlan
ExecStart=%s run --config %s
Restart=on-failure
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
`, quote(exe), quote(path))
	return nil
}
