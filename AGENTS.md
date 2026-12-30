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
- 输出编码统一 UTF-8：`bash` 工具会在每条命令前切 `chcp.com 65001`，并设置 `LANG` / `LC_ALL` / Python UTF-8 环境；原生 `pwsh` 工具一侧由插件在 `subprocess.spawn` 注入 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` 并给文件读取与 stderr 兜底；中文输出不得出现乱码。
- 全局替换会移除所有 Agent 的 pwsh 工具，可能让依赖 PowerShell 的 Agent 异常；不要在未告知用户的情况下启用全局模式。输入框旁的终端选择器在选「Git Bash（全局）」时会先弹确认框。

## 执行主机（execution host）

- `bash` 在**所有终端模式**下都注册（PowerShell 模式也有），并声明 `host: 'bound'`：会话选中远端执行主机时，命令在**目标机器**上以 POSIX `bash -c` 执行；主机是 `local` 时走 Git Bash（行为不变）。
- PowerShell 模式里 `bash` 与 `pwsh` 并存：本机命令用 `pwsh`，`bash` 在本机退回 Git Bash；本机找不到 Git Bash 时 `bash` 会报明确错误，不会静默改用 PowerShell。
- 上面「终端」一节里的 `chcp` / `LANG` / `LC_ALL` / `PYTHONUTF8` / `--noprofile --norc` 补丁**只作用于本地分支**，不会带到远端；远端使用守护进程自己的环境。
- 「必须完全访问才能启动 Git Bash」只对本地 Windows 执行器成立，远端分支不做该校验；远端沙箱按 `sandboxPolicy` 下发（模式原样，`workspaceRoot` 换成目标机器上的目录）。
- `pwsh` 只在本机可用；会话选中远端主机时请用 `bash`。
- 远端 `workdir` 用远端路径语义：相对路径按 `exec.host.cwd` 解析；目录不存在时工具返回 `workdir "…" is not a directory on host "…"`。本地路径写法（`C:\dir`、`/c/dir`、`cygpath`）**不适用于**远端。
- 后台任务绑定启动时选中的主机，切换主机不影响已经在跑的 job；远端后台输出在命令结束后一次性写入，运行期间读不到中间输出。
- 远端不提供 spill 文件路径，截断只提示 `earlier output was dropped on the execution host`。
- **WSL 模式 + 远端主机**：WSL 的 `bash` 由 `dsh-wsl-shift` 提供且未声明 `host: 'bound'`，选中远端主机会 `HOST_UNSUPPORTED`；在此之前请切回 `local`，或换用 Git Bash / PowerShell 模式。

## 工具注册健康检查（2026-12-30）

- 判断 `bash` / `pwsh` 是否仍挂在该 Agent 上，**必须**用 `tools.registered(name, agent)`（旧 DSH 无此方法时才退回 `tools.get(name, agent)`），统一通过 `isToolRegistered` / `visibleTool`。
- **禁止**只用 `tools.get(name, agent)` 做健康检查：0.3.0 的 `get()` 查该 scope 选中的 root registry，PTC/program root 只暴露 `run_code`，会把已注册的 `bash` 误判为缺失 → `applyAgent` 每轮 `tools/change` 都重挂 → 注册又触发 `tools/change` 的自激循环（每 50ms 新建隔离 shell/工具/effect，宿主 old space 堆到数 GB、CPU 吃满）。
- `registered()` 抛 `ToolCompositionError`（`INVALID_TOOL_COMPOSITION`）表示同名冲突，必须按「存在」处理，交给 `registerOwnTool` 诊断；其余异常才按不可见。
- 回归测试：`node tools/test-visible-tool.mjs`（或 `npm test`），覆盖 native root、PTC root、restrict 隐藏、旧版回退、冲突异常按存在、其余异常按不可见处理。
