package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"syscall"
	"time"
)

func prepareConsole() {
	kernel := syscall.NewLazyDLL("kernel32.dll")
	kernel.NewProc("SetConsoleCP").Call(65001)
	kernel.NewProc("SetConsoleOutputCP").Call(65001)
}

func sleepCheck() *check {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, "powercfg.exe", "/query", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE").Output()
	if err != nil {
		return nil
	}
	// 本地化的 powercfg 输出末两项依次为交流、直流电源的索引。
	m := regexp.MustCompile(`(?i)0x[0-9a-f]+`).FindAllString(string(b), -1)
	if len(m) < 2 {
		return nil
	}
	seconds, err := strconv.ParseUint(m[len(m)-2], 0, 32)
	if err != nil {
		return nil
	}
	if seconds > 0 {
		return &check{"warn", "接通电源后会自动睡眠，请改为从不睡眠。"}
	}
	return &check{"ok", "接通电源后不会自动睡眠。"}
}

func service(cmd, exe, path string) error {
	script := `$ErrorActionPreference='Stop'
 Unregister-ScheduledTask -TaskName GuanlanRelay -Confirm:$false`
	if cmd == "install" {
		script = `$ErrorActionPreference='Stop'
 $action=New-ScheduledTaskAction -Execute $env:GL_EXE -Argument ('run --config "' + $env:GL_CONFIG + '"') -WorkingDirectory (Split-Path -LiteralPath $env:GL_EXE)
 $trigger=New-ScheduledTaskTrigger -AtStartup
 $settings=New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
 Register-ScheduledTask -TaskName GuanlanRelay -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -Force`
	}
	p := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	p.Env = append(os.Environ(), "GL_EXE="+exe, "GL_CONFIG="+path)
	if p.Run() != nil {
		return errors.New("计划任务操作失败，请以管理员身份运行并检查计划任务服务")
	}
	fmt.Println("计划任务已更新。")
	return nil
}
