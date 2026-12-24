package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// 发布时由链接参数写入。
var version = "dev"

const usage = "用法：guanlan-relay [--config 文件] init --role entry|turn|both --domain 域名或IP [--name 名称] [--listen 地址] [--force]，或 run、code、rotate、status [--json]、install、uninstall、version"

func main() {
	prepareConsole()
	log.SetOutput(os.Stdout)
	input := bufio.NewReader(os.Stdin)
	if err := command(os.Args[1:], input); err != nil {
		fmt.Println("错误：", err)
		if runtime.GOOS == "windows" && len(os.Args) == 1 {
			fmt.Print("按回车键退出…")
			input.ReadString('\n')
		}
		os.Exit(1)
	}
}

func initialize(path string, args []string, input *bufio.Reader) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	role := fs.String("role", "", "")
	domain := fs.String("domain", "", "")
	name := fs.String("name", "", "")
	listen := fs.String("listen", "", "")
	force := fs.Bool("force", false, "")
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return errors.New(usage)
	}
	if input != nil {
		fmt.Print("选择用途（1 网页入口，2 媒体中转，3 两者）：")
		s, _ := input.ReadString('\n')
		*role = strings.NewReplacer("1", "entry", "2", "turn", "3", "both").Replace(strings.TrimSpace(s))
		fmt.Print("输入公网域名或 IP 地址：")
		s, _ = input.ReadString('\n')
		*domain = strings.TrimSpace(s)
	}
	if !validHost(*domain) {
		return errors.New("请输入域名或 IP 地址，无需协议和端口")
	}
	c := defaults()
	c.Name = *name
	if c.Name == "" {
		c.Name, _ = os.Hostname()
		if c.Name == "" {
			c.Name = *domain
		}
	}
	c.Entry.Enabled = *role == "entry" || *role == "both"
	c.Turn.Enabled = *role == "turn" || *role == "both"
	if !c.Entry.Enabled && !c.Turn.Enabled {
		return errors.New("请选择网页入口、媒体中转或两者")
	}
	if *listen != "" {
		if c.Entry.Enabled {
			c.Entry.Listen = *listen
		} else {
			c.Turn.Listen = *listen
		}
	}
	if c.Entry.Enabled {
		host := *domain
		if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
			host = "[" + host + "]"
		}
		c.Entry.PublicURL = "https://" + host
	}
	if c.Turn.Enabled {
		c.Turn.PublicHost = *domain
	}
	c.rotate()
	if err := saveConfig(path, c, *force); err != nil {
		return err
	}
	fmt.Println(c.code())
	return nil
}

func command(args []string, input *bufio.Reader) error {
	exe, err := os.Executable()
	if err != nil {
		return errors.New("找不到程序路径")
	}
	path := filepath.Join(filepath.Dir(exe), "guanlan-relay.json")
	var rest []string
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--config":
			i++
			if i >= len(args) {
				return errors.New(usage)
			}
			path = args[i]
		case strings.HasPrefix(args[i], "--config="):
			path = strings.TrimPrefix(args[i], "--config=")
		default:
			rest = append(rest, args[i])
		}
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return errors.New("配置路径无效")
	}
	if len(rest) == 0 {
		if _, err := os.Stat(path); os.IsNotExist(err) {
			if err := initialize(path, nil, input); err != nil {
				return err
			}
		}
		rest = []string{"run"}
	}
	cmd := rest[0]
	if cmd == "init" {
		return initialize(path, rest[1:], nil)
	}
	if len(rest) > 1 && !(cmd == "status" && len(rest) == 2 && rest[1] == "--json") {
		return errors.New(usage)
	}
	switch cmd {
	case "version":
		fmt.Println("guanlan-relay " + version)
		return nil
	case "install", "uninstall":
		return service(cmd, exe, path)
	case "help", "--help", "-h":
		fmt.Println(usage)
		return nil
	case "code", "rotate", "run", "status":
	default:
		return errors.New(usage)
	}
	c, err := loadConfig(path)
	if err != nil {
		return err
	}
	switch cmd {
	case "code":
		fmt.Println(c.code())
	case "rotate":
		c.rotate()
		if err := saveConfig(path, c, true); err != nil {
			return err
		}
		fmt.Println("旧码立即作废，请立即重启程序使新密钥生效，并更新主控端连接码。")
		fmt.Println(c.code())
	case "status":
		return printStatus(c.Status.Listen, len(rest) == 2)
	case "run":
		return run(c)
	}
	return nil
}
