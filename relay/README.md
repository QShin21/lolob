# 观澜中转程序

两台机器各放一个适配系统架构的可执行文件，无需安装 Go 或 Node。自行编译时在本目录用 Go 1.27 执行 `CGO_ENABLED=0 go build -o guanlan-relay .`，编译 Windows 版时加上 `GOOS=windows GOARCH=amd64`，输出名改为 `guanlan-relay.exe`。

| 机器 | 域名示例 | 需要从外网放行 |
| --- | --- | --- |
| Linux 网页入口 | `ob.example.com` | TCP 443 到已有 Nginx |
| Windows 媒体中转 | `turn.ob.example.com` | UDP 3478、TCP 3478、UDP 50000–50100 |

8790 仅供本机反向代理使用，8791 是本机管理页。不要把这两个端口公开。主控端只需主动连出。

## Linux 网页入口

把 `ob.example.com` 解析到服务器，为该域名配置证书。用运行服务的普通用户在独立目录中执行以下命令。

```sh
chmod +x guanlan-relay
./guanlan-relay init --role entry --domain ob.example.com --name 网页入口
./guanlan-relay run
```

在 Nginx 的 `http` 块添加 `map`，将示例 `server` 合并到已有配置，调整证书路径。此例假设 Nginx 直接面对客户端，用直连地址覆盖外部传入的转发头。

```nginx
map $http_upgrade $guanlan_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name ob.example.com;
    ssl_certificate     /etc/letsencrypt/live/ob.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ob.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Authorization $http_authorization;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $guanlan_connection;
        proxy_buffering off;
        proxy_read_timeout 75s;
        access_log off;
    }
}
```

执行 `sudo nginx -t`，检查通过后重载 Nginx。访问 `https://ob.example.com/healthz` 应得到 `ok`。按 Ctrl+C 停止前台进程，运行 `./guanlan-relay install`，按输出说明保存 systemd 单元并启用。确保单元中的用户能读取配置。`uninstall` 只打印移除步骤。

## Windows 媒体中转

1. 给主机固定局域网地址。用路由器或动态 DNS 客户端持续更新 `turn.ob.example.com` 的 A 记录，指向家宽公网 IPv4。中转每 30 秒重新解析域名。
2. 路由器按表中端口一对一转发到该主机，在 Windows 防火墙放行相同入站端口。将接通电源时的自动睡眠设为“从不”。
3. 将程序放在仅管理员和 SYSTEM 可写的本机目录。用管理员 PowerShell 在该目录执行以下命令。

```powershell
.\guanlan-relay.exe init --role turn --domain turn.ob.example.com --name 媒体中转
.\guanlan-relay.exe install
Start-ScheduledTask -TaskName GuanlanRelay
```

计划任务在开机时启动，失败后每分钟重试。可用 `Stop-ScheduledTask -TaskName GuanlanRelay` 停止，再用 `.\guanlan-relay.exe uninstall` 移除。也可直接双击程序，首次按提示选择用途和域名，保持窗口开启。

## 接入和排查

- 在主控端分别导入两台机器的 `GLR1.` 连接码。用 `code` 再次查看。连接码含密钥，切勿发给远端人员。远端人员只使用主控端生成的协作链接。
- 在各机访问 `http://127.0.0.1:8791/`，或执行 `status`、`status --json`。外网可达性请在主控端查看。
- 默认配置为可执行文件旁的 `guanlan-relay.json`，各命令均支持 `--config 路径`。限制配置文件的读取权限。更换密钥时先停服务，执行 `rotate`，立即重启并重新导入新码。运行中的进程只在启动时读取密钥。
- `--role both` 可在同一台机器启用两项服务。`--listen` 对 `entry` 和 `both` 设置网页监听地址，对 `turn` 设置媒体监听地址。修改中继端口范围时同步调整防火墙和路由器。`turn.allowPrivatePeers` 仅供隔离测试，公网部署保持关闭。
