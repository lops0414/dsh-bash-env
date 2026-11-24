# 项目规则（AGENTS.md）

## 回复语言

- 始终使用简体中文回复用户，除非用户明确要求使用其他语言。
- 代码、命令、路径、标识符、错误原文保持原样，不要为了“翻译”而改写。
- 这条规则适用于本仓库及其会话；插件也会把同样的语言规则写进系统提示，保证换会话后仍然生效。

## 终端

- 本机是 Windows。需要执行 shell 命令时，统一使用 `bash` 工具（Git Bash / MSYS2），不要使用 `pwsh` 或 PowerShell，除非用户明确要求。
- 路径两种写法都可用：Windows 形式 `C:\dir`，Git Bash 形式 `/c/dir`；需要转换时用 `cygpath -w` / `cygpath -u`。
- Git Bash 调用原生 Windows 程序时，以 `/` 开头的参数可能被 MSYS 改写；必要时加 `MSYS_NO_PATHCONV=1` 前缀，或用双斜杠表示参数。
- 受限权限（read-only / workspace-write）下 Git Bash 无法启动（Cygwin 需要命名管道）。遇到时请让用户把会话权限切换为「完全访问」（danger-full-access）。
- 输出编码统一 UTF-8：插件会在每条命令前切 `chcp.com 65001`，并设置 `LANG` / `LC_ALL` / Python UTF-8 环境；中文输出不得出现乱码。
- 全局替换会移除所有 Agent 的 pwsh 工具，可能让依赖 PowerShell 的 Agent 异常；不要在未告知用户的情况下启用全局模式。输入框旁的终端选择器在选「Git Bash（全局）」时会先弹确认框。
