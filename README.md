# dsh-bash-env

DeepSeek Harness 的 Windows 终端插件：在输入框「完全权限」右侧加一个**终端选择器**，
按会话切到 **Git Bash（MSYS2）**；全局替换、默认终端、bash 路径和超时在插件自己的
**设置 → Git Bash 终端** 页面里配置。只有一个插件卡片。

> ⚠️ **全局替换的代价**：所有 Agent 的 `pwsh` 都会被隐藏，依赖 PowerShell 的 Agent / 子 Agent
> 会异常。全局开关在设置页里，旁边会直接显示警告；只想一个会话用 bash 时，用输入框旁的选择器即可。

---

## 一、之前为什么把 DSH 搞崩了

第一版用了两条错误路线，已经删除：

1. **改宿主 `ctx.shell`**：禁用 `pwsh-sandbox`、把 Git Bash 执行器挂到宿主平面。
   patch 在运行中替换 shell 提供者，和 `sessionController` 的启动时序冲突，于是出现：
   `active Service "sessionController" is unavailable (gateway/service-unavailable)`，会话历史加载失败。
2. **在 Agent ctx 上再提供 `shell`**：Cordis 的普通服务查找会先命中 Host realm，
   `tool-bash` 仍然执行 PowerShell；同时 `new LocalBashExecutor()` 直接撞上
   `service "shell" has been registered at <SandboxPwshExecutor>`。

现在的做法**完全不碰宿主 composition**：

- bundle 只插入一个管理器插件；
- 用户选 Git Bash 时，在**该 Agent 自己的 ctx** 上注册一个自定义 `bash` 工具；
- 这个工具直接实例化官方 `LocalBashExecutor`，但把 argv 换成 Git Bash 的 `bash.exe`；
- 执行器放在 `agent.ctx.isolate('shell')` 的独立服务域里，所以不会和宿主的 pwsh shell 冲突；
- 所有注册随 Agent 销毁，只影响这个 Agent；全局替换只是对所有 Agent 做同一件事。

因此不会再出现替换宿主 shell 导致的启动竞态，`sessionController` 也不会再不可用。

### 2026-12-30 修复：PTC 会话无限重挂导致宿主内存堆积、CPU 占满

DSH 0.3.0-rc.2 里 `ctx.tools.get(name, agent)` 查的是该 Agent 当前选中的 root registry：
PTC/program root 只暴露程序入口 `run_code`，**即使 `bash` 已注册也返回 `undefined`**。
插件旧版拿 `get('bash', agent)` 当健康检查；一旦进程里存在走 PTC root 的 Agent，
`healthy()` 永远为假，每次 `tools/change` 都 `unmountBash` → 重新 `createBashTool` /
`isolate('shell')` / `register` / `restrict` / `systemPrompt.section`，注册又触发
`tools/change`，每 50ms 一轮无限自激：

- v8 CPU profile：约 **88%** 样本落在 `mountOurBash → registerOwnTool → visibleTool →
  ctx.get('tools').get → cordis locate()`；宿主持续吃满约 1 个核；
- 12 小时不重启：宿主 old space 涨到约 **2.68GB 常驻**（强制 GC 只回收约 60MB），
  `session/list` TTFB 从 30–70ms 恶化到约 190ms 并继续变慢。

修复：`isToolRegistered(tools, name, agent)` 优先用 `tools.registered(name, agent)`
（直接查该 scope 的注册并尊重 `restrict`，不经过 root）；没有 `registered` 的旧版才退回 `get`。
热重载后同一宿主 CPU 采样 **99.7% idle**、`session/list` 回到约 29ms、注册表稳定 8 个会话；
`node tools/test-visible-tool.mjs` 覆盖 native root、PTC root、restrict 隐藏、旧版回退与异常。
已被旧循环持有、GC 无法回收的堆需要重启一次桌面端释放；修复后的插件不会再自激增长。

补充边界（2.3.2）：

- `registered()` 抛 `ToolCompositionError`（`INVALID_TOOL_COMPOSITION`，同名定义不止一份或包含成环）时，
  `isToolRegistered` 按**存在**返回——注册不但存在而且已冲突，按缺失处理会让健康检查不断重挂、
  再撞回同一冲突。其余异常（服务不可用、方法抛错）仍按不可见处理。
- `everRestricted` 只在限制前确实能看到 `pwsh` 时才记为 true；`pwshAvailable` 记录挂载时 `pwsh` 是否真的存在。
  0.3.0 的 `restrict({ deny })` 对不存在的名字也会成功，预设本来没有 `pwsh`（最小化预设）时不会因
  「仍不可见」反复重挂或误报「无法撤销的限制」。

---

## 二、怎么用

### 输入框旁的终端选择器

1. 在输入框左下角、`完全权限` 的右边找到终端选择器。
2. 菜单只有两个选项：**PowerShell** / **Git Bash**，不再区分「本会话 / 全局」。
3. 选择 **Git Bash** 后，当前会话切换到 Git Bash；`pwsh` 从本会话消失。
4. 如果当前权限不是「完全访问」，先把权限切到「完全访问」——Cygwin 在受限令牌下无法创建命名管道，Git Bash 会启动失败。
5. 执行 `uname -s`，应输出 `MINGW64_NT-...`。

### 设置页面：Git Bash 终端

从 **设置 → Git Bash 终端** 打开独立配置页（和上下文压缩插件的设置页一样，是插件自己注册的 settings section）：

| 选项 | 说明 |
|---|---|
| **新会话默认终端** | `PowerShell` / `Git Bash`。没有单独切换过的会话使用它。 |
| **对所有 Agent 生效（全局替换）** | 开启后所有现存和新建 Agent 都使用 Git Bash；依赖 PowerShell 的 Agent/子代理会异常。设置页会直接显示警告。 |
| **修复 PowerShell 5.1 中文编码** | 默认开启；在原生 `pwsh` 命令前设置 `Get-Content` / `Select-String` / `Import-Csv` 默认 UTF-8，避免 5.1 把 UTF-8 中文文件读成乱码；同时给 `pwsh` 的子进程注入 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`，避免 Python 在管道里按 GBK 输出被当成 UTF-8 解码；语法错误的 GBK stderr 也兜底解码。 |
| **Git Bash 路径** | 留空自动探测；自定义时填 `bash.exe` 绝对路径，可点「重新检测」验证。 |
| **命令超时（毫秒）** | 1000–600000，默认 120000；只作用于前台调用，后台任务不受此超时限制。 |

保存后立即应用到现有 Agent；路径或超时变化会重建现有 bash 执行器。

### 斜杠命令

选择器底层走同一个命令，也可以直接输入：

```text
/terminal status     # 当前终端与作用域
/terminal bash       # 本会话用 Git Bash
/terminal pwsh       # 本会话用 PowerShell
/terminal global     # 全局 Git Bash（有风险）
/terminal off        # 清空全局和会话设置
```

状态保存在 `$DSH_HOME/dsh-bash-env/state.json`，重启后按会话恢复。

### 切到 PowerShell 后拿不到 `pwsh` 工具？

曾经出现过的两个症状：

1. 用选中器切到 **PowerShell** 后，模型每次调用 `bash` 都被拒，报「Git Bash 尚未为此会话启用」；
2. 更严重的一种：切到 PowerShell 后 `bash` 被拒，但 `pwsh` 工具**根本没出现**，终端彻底不可用。

原因有两个，都已修复：

**（1）拒绝逻辑取错了 Agent。** `tools.guard` 里原本用 `ctx.agents.currentInitiator()` 判断“当前是哪个会话”，同一进程里开着多个会话/子 Agent 时它会指向另一个 Agent，那个 Agent 恰好是 PowerShell 模式，于是把真正处于 Git Bash 模式的会话的 `bash` 调用也拦了。
现在改用这次调用自己的 `exec.agent`（取不到才回退 `currentInitiator`）。

**（2）用 `tools.restrict` 隐藏 `pwsh` 曾经会留下解不开的死限制。** `restrict` 是匿名限制，只能由当时返回的 disposer 撤销；插件重载、Agent 重建、记录丢失之后，这条 `deny: ['pwsh']` 谁也解不开，切回 PowerShell 时 `pwsh` 就永久不可见。

`pwsh` 仍然必须从 Git Bash 模式的工具目录里消失，所以新版继续用 restrict 隐藏它，但加了**两层可恢复性**：

1. **进程级撤销登记表**：每次 `restrict` 都按 `sessionId` 记录 disposer 到 `globalThis`，插件换实例、Agent 重建后仍能撤销；
2. **切回时自愈**：切到 PowerShell 时用 `visibleTool(agent, 'pwsh')` 检查可见性（内部优先 `ctx.tools.registered(name, agent)`，旧版回退 `get`；原因见上面的 2026-12-30 记录），如果 `pwsh` 看不到、且本会话确实挂过 `deny: ['pwsh']`，就调用该会话登记过的所有 disposer，再检查一次。成功会写 warn 说明撤销了几条；仍失败则明确要求重启 DSH。

最终行为：

| 模式 | 工具目录 | 调用行为 |
|---|---|---|
| Git Bash | 只有 `bash`（`pwsh` 隐藏） | `bash` 正常 |
| PowerShell | 只有 `pwsh`（`bash` 撤销） | `pwsh` 正常；若模型误调 `bash`，得到「请改用 pwsh」的引导 |

其它配套修复：

- guard 改用这次调用自己的 `exec.agent`（取不到才回退 `currentInitiator`），修掉“取错会话导致误拒”；
- `tools/change` / `app-boot/config-reload` 后重新对齐所有 Agent，撤销失败写 warn 而不是静默吞掉；
- 新增只读诊断路由 `GET /plugins/dsh-bash-env/agents`，给出每个会话的 `visible`（限制后可见）与 `registrations`（仍登记的注册数）。

诊断输出示例（同一进程里两条会话，模式互不影响）：

```json
{"sessionId":"session-ec23…","mode":"pwsh","storedSession":"pwsh","recordMode":"pwsh","visible":{"bash":false,"pwsh":true}}
{"sessionId":"session-49c1…","mode":"bash","storedSession":"bash","recordMode":"bash","visible":{"bash":true,"pwsh":false}}
```

判读：

- bash 会话的 `visible.pwsh === false` 是**正常**（已按要求隐藏），切回 PowerShell 后 `visibleTool(agent, 'pwsh')`（`tools.registered`，旧版回退 `get`）会重新解析出它；
- 如果**切回 PowerShell 之后**仍是 `visible.pwsh === false`，说明有一条本插件撤销不了的限制，日志会给出明确提示，需完整重启 DSH。

**（3）旧实例注册的 `bash` 会让“切走”失效。** `tools.register` 的 disposer 锚定在注册时的 `agent.ctx` 上：插件热重载换实例后，旧实例注册的 `bash` 工具仍然挂在 Agent 上，而新实例手里没有它的 disposer——于是模型工具目录里一直有 `bash`，切到 PowerShell 也删不掉。

现在把所有注册（bash 工具、system prompt section、隐藏 pwsh 的 restrict）按 `sessionId` 记进进程级注册表，并在两处做对账：

- 挂载前先撤销该会话的遗留注册，避免重复注册；
- 每次 `applyAgent` 检查 drift：模式已是 PowerShell 但 `visibleTool(agent, 'bash')` 仍能看到 `bash`，就按会话撤销遗留注册并写 warn。

因此“切到 PowerShell 但工具目录里只有 bash”这类漂移会被自动清理。

**（5）真正的原因：模型会凭上下文惯性发起清单里不存在的 `bash` 调用。**

这条是跨会话实测出来的（用 `dsh-cross-session-message` 直接问当事会话，再比对宿主侧日志）：

```text
session 日志 request/header（宿主发给模型的工具清单，seq=5708）：
  tools = [..., pwsh, read, ...]   bash=false  pwsh=true

同一会话 tool/call（模型实际发出的调用）：
  seq=5741  name=bash  {"command":"uname -s; pwd", ...}
  seq=5759  name=bash  {"command":"$PSVersionTable.PSVersion.ToString(); Get-Location"}
```

也就是：**工具目录早就没有 `bash` 了，是模型自己写出了 `bash`**。该会话历史里 `bash` 调用 270 次、`pwsh` 只有 20 次，模型被自己的历史带偏；它还会照着“我看到的工具”这种不可靠的自我描述回答“pwsh 不存在”，让排查方向被误导。

旧行为是直接拒绝，于是这类会话彻底没法干活。**0.2.2-rc.5 及更早**会把它改名成 `pwsh` 继续执行（`tools/execute` 阶段改写工具名）；**0.3.0 起不再可行**——`tools/execute` 拿到的 `exec.definition` 在 prepare 阶段就已固定，改名不会重新解析工具。因此现在改为**明确拒绝 + 指路**：

- PowerShell 模式下误调 `bash` → `Error: 本会话终端是 PowerShell，没有 bash 工具。请改用 pwsh 工具执行命令，不要重试 bash。`
- Git Bash 模式下误调 `pwsh` → 提示改用 `bash`，并说明可以让用户在选择器里切换。

结果不会再“静默失败”，也不会再尝试无法成立的改名。手动换会话的工具目录仍是最快的兜底。

> 历史记录（0.2.2-rc.5 实测，行为已不适用于 0.3.0）：同一会话里模型发出 `bash` 调用，被改写成 `pwsh` 执行并返回 `verify-note …`，当时证明“名字错也能真的执行”。

### 手动验证某个会话的切换

`POST /plugins/dsh-bash-env/session-mode`，body：

```json
{"session":"session-49c1bbdf-…","mode":"bash"}
```

> 0.3.0 起 WebServer 路由默认要求认证：这条会改变会话状态的写路由保持默认（浏览器登录 Cookie 或 `/connect` 换到的 API 凭据）。只读的 `GET /agents`、`/terminal-state`、`/detect` 与 `GET /settings` 已声明 `auth: 'anonymous'`，本机 curl 即可读。

它走的是和输入框选择器**完全相同**的 `/terminal` 命令，返回切换后的实际视图：

```json
{"ok":true,"mode":"bash","visible":{"bash":true,"pwsh":false},"registrations":3}
```

切回：

```json
{"ok":true,"mode":"pwsh","visible":{"bash":false,"pwsh":true},"registrations":1}
```

`registrations` 是该会话名下仍登记的注册数：

- Git Bash 模式 = 3（bash 工具 + 隐藏 pwsh 的限制 + Git Bash 提示段）；
- PowerShell 模式 = 1（只剩“bash 不存在”的提示段，工具与限制都已撤销）；
- 若 PowerShell 模式下大于 1，说明还有旧注册没清掉。

### 切换是否影响进行中的那一轮？

工具目录与系统提示都是**每次请求重新组装**的：

- 切换本身立即生效（`visible` 立刻改变）；
- 正在执行的那一步已经拿到的工具集不会中途改变，**下一步**就会用新的目录；
- 因此切换后继续对话即可，不需要新开会话。确实遇到模型仍死调用旧工具时，新开会话是最省事的兜底，但不再是必需。

### 后台任务

自定义 `bash` 工具支持 `run_in_background: true`，和官方 bash 工具使用同一套 jobs：

```text
bash(command, run_in_background=true)
  → background job started: bash-xxxxxxxxxxxxxxxx
    [status: running]

job_output(job_id, wait=true)   # 收集输出
job_list()                      # 列出所有后台任务
job_kill(job_id)                # 取消
```

- 后台任务**不应用前台 timeout**；执行器内部用 24 小时作为安全上限。
- 任务完成会收到 in-session 通知，不需要轮询。
- 依赖组合里的 `ctx.jobs` 与 `job_output` / `job_list` / `job_kill` 工具；当前 desktop profile 已加载。
- 输出走同一套 UTF-8 处理，后台中文同样正常。

---

## 三、安装与卸载

在 Web GUI 的 **Plugins → Add plugin** 填本地目录：

```text
D:\contribute\dsh-bash-env
```

或让 Agent 调用 `plugin_manager.install_bundle`，`target` 传上面的绝对路径。

卸载：在插件卡片上关闭开关，或 `plugin_manager.set_bundle` / `remove_bundle`。
不会残留宿主 patch，也不会改用户的 `cordis.patch.yml`。

要求：

- Windows 10/11；
- 已安装 [Git for Windows](https://gitforwindows.org/)；
- DSH `>= 0.2.2-rc.5`（0.3.0-rc.2 上已验证；可见性判断优先走 `ctx.tools.registered(name, agent)`，没有该方法的旧版回退 `ctx.tools.get`）。执行主机支持需要 `ctx.execHosts`（`@deepseek-ai/dsh-exec-host` 与 `tool-exec-host` 行）。

### bash.exe 探测顺序（没有硬编码任何机器路径）

1. 环境变量 `DSH_GIT_BASH`；
2. 注册表 `HKLM\SOFTWARE\GitForWindows`、`HKLM\SOFTWARE\WOW6432Node\GitForWindows`、`HKCU\SOFTWARE\GitForWindows` 的 `InstallPath`；
3. `git --exec-path` 反推安装根，再逐级向上找 `bin\bash.exe` / `usr\bin\bash.exe`；
4. `%ProgramFiles%` / `%ProgramW6432%` / `%ProgramFiles(x86)%` 下的 `Git\bin\bash.exe`、`Git\usr\bin\bash.exe`；
5. `%LOCALAPPDATA%\Programs\Git\...`、Scoop（`%USERPROFILE%\scoop\apps\git\current\...`）、Chocolatey；
6. PATH 中 `git.exe` 所在目录的上一级 `bin\bash.exe` / `usr\bin\bash.exe`；
7. PATH 中直接包含的 `bash.exe`，但必须通过 `bash --version` 的 `MSYS` / `MINGW` 校验，避免 `C:\Windows\System32\bash.exe`（WSL）被误认。

第 6 步排在第 7 步前面，否则 WSL 启动器会抢先，`uname -s` 会错误地输出 `Linux`。
自定义安装位置且不在注册表/PATH 时，设置 `DSH_GIT_BASH` 即可。

---

## 四、UTF-8 / 中文输出

这里要区分两条路径，避免把 DSH 自带能力算成插件增强。

### 1. 通过本插件的 `bash` 工具调用 PowerShell / cmd / Python

每条 bash 命令执行前，插件会：

1. 执行 `chcp.com 65001`，把 Windows 控制台代码页切到 UTF-8；
2. 注入 `LANG=C.UTF-8`、`LC_ALL=C.UTF-8`、`LC_CTYPE=C.UTF-8`、`PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`。

实测（都从本插件的 `bash` 工具发起）：

```text
printf 'POSIX 中文'
cmd.exe /c "echo cmd 中文"
powershell.exe -NoProfile -Command "Write-Output '中文来自 powershell.exe（bash 工具内）'"
python -c "print('python 中文')"
```

输出全部为正确中文，stderr 同样。  
PowerShell 子进程里的编码实测：

```text
[Console]::OutputEncoding.WebName → utf-8
$OutputEncoding.WebName            → us-ascii
```

`$OutputEncoding` 是 PowerShell 对“管道传给原生程序”的默认编码，不影响控制台中文输出；`Write-Output` 显示中文正常。如果你要在 PowerShell 里把中文通过管道传给原生程序，需要在该 PowerShell 命令内部自行设置 `$OutputEncoding`。

### 2. 原生 `pwsh` 工具（输入框选 PowerShell）

DSH 官方的 `@deepseek-ai/dsh-pwsh-local` 在每条命令前自带：

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);
$OutputEncoding = [System.Text.UTF8Encoding]::new($false);
```

这解决的是**控制台输出**，不是**文件读取**。本机只装了 Windows PowerShell 5.1，实测：

```text
Write-Output '中文来自原生 pwsh 工具'        → 正常
Get-Content -TotalCount 4 README.md          → 乱码（5.1 默认按 ANSI 读 UTF-8 文件）
Get-Content -Encoding UTF8 -TotalCount 4 ... → 正常
```

所以本插件在**进程参数层**（`ctx.subprocess.spawn` 的 argv）给命令注入：

```powershell
$PSDefaultParameterValues['Get-Content:Encoding']='utf8';
$PSDefaultParameterValues['Select-String:Encoding']='utf8';
$PSDefaultParameterValues['Import-Csv:Encoding']='utf8';
```

然后才是原命令。实测同一个 `Get-Content -TotalCount 4 README.md` 已经输出正确中文，不需要模型自己记得加 `-Encoding UTF8`。

#### 原生子进程（Python 等）的中文输出

DSH 官方的 `ENCODING_PREAMBLE` 只设了 PowerShell 自己的 `[Console]::OutputEncoding` / `$OutputEncoding`，**不会改变子进程**用什么编码写 stdout。在简体中文 Windows 上，`python` 的 stdout 接管道时默认用 GBK（`sys.stdout.encoding == 'gbk'`），而 PowerShell 已经按 UTF-8 去解码它，于是：

```text
python -c "print('中文测试：检查通过')" 2>&1 | Select-Object -Last 1
→ ���Ĳ��ԣ����ͨ��          （GBK 字节被当成 UTF-8，出现 � 或 æ£€æŸ¥）
```

修复：在本插件的 `subprocess.spawn` 包装里，对每条 `pwsh` 命令（开关开启时）给子进程环境注入

```text
PYTHONUTF8=1
PYTHONIOENCODING=utf-8
```

这两项对非 Python 程序无副作用，会经环境变量继承给它们启动的 Python 子进程。修复后同一命令输出正确中文：

```text
python -c "import sys; print('中文测试：检查通过', sys.stdout.encoding)" 2>&1 | Select-Object -Last 1
→ 中文测试：检查通过 utf-8
```

`bash` 工具一侧早已在 `spawnSpec.env` 里注入 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` / `LANG` / `LC_ALL`，因此在 Git Bash 里跑 Python 同样是 UTF-8。

> 已知边界：个别 Windows 自带控制台工具（如 `ipconfig` 的适配器名称）无视控制台代码页、始终按系统 ANSI 代码页写字节，PowerShell 按 UTF-8 解码它们仍可能出现 ``；`cmd /c dir`、`node`、`git`、`wsl.exe` 与上面这些常见开发工具不受影响。

#### 为什么注入在进程参数层，而不是工具参数

早期实现在 `tools/pre-execute` 里原地改 `exec.arguments.command`，结果把 preamble 写进了：

- `job/registered` 的 `label` → 后台任务面板显示 `$PSDefaultParameterValues[...]` 噪音；
- 工具卡片的命令标题（presentation 读的是同一份参数）。

会话日志里的 `tool/call` 参数虽然是模型原文，但 job label 是开始执行时从参数快照的，所以“执行完再还原参数”也救不回来。

现在改为在 `ctx.subprocess.spawn(spec)` 上重写 argv 里 `-Command` 的载荷：

```text
tool/call arguments : {"command":"Get-Content -TotalCount 4 'locale\\zh.json'", ...}
job/registered label: "Get-Content -TotalCount 4 'locale\\zh.json'"
实际 argv           : ... -Command "<官方编码 preamble><本插件 UTF-8 preamble><原命令>"
输出                : 正确中文
```

即 **执行带、显示不带**：模型写的命令、工具卡片、后台任务标题、会话日志全部保持原样。

> 中途试过包装 `ctx.shell.resolve`，问题是该服务是代理对象，包装在不同热重载代次之间会被旧实例撤掉/叠加，还会出现注入时有时无、甚至自递归栈溢出。`subprocess.spawn` 是最终执行边界，只有一层，不存在这个问题。

其它说明：

- 只改写 argv[0] 是 `powershell.exe` / `pwsh.exe` 且带 `-Command` 的进程；别的进程（bash、node、git）一律不动。
- 只对含 `Get-Content|gc|cat|type|Select-String|sls|Import-Csv|ipcsv` 的命令注入，`go test`、`git status` 这类命令完全不带 preamble。
- 语句用 `; ` 拼在同一行，PowerShell 错误行号不会偏移。
- 设置页开关「修复 PowerShell 5.1 文件读取编码」默认开启，开关状态放在进程级共享对象里，保存后**立即生效**（不必重启插件）。
- 本机实测：这个 5.1 构建（5.1.22621.6133）对**未指定** `-Encoding` 的 `Get-Content` 已经按 UTF-8 读取，所以关掉开关时普通读取也不一定复现乱码；但显式 `-Encoding Default` 仍会按 GBK 解码而乱码。注入的作用是让行为不依赖构建版本，并且覆盖别名 `gc/cat/type/sls/ipcsv`。
- PowerShell 7 默认 UTF-8，注入也无害。
- 这是本插件对原生 `pwsh` 工具的增强，不是 DSH 自带行为。
- 若界面里还看到 `$env:XXX='1'` 之类前缀，那是别的插件（例如 dsh-view-remote）自己改工具参数造成的，与本插件无关。

#### 语法错误的乱码（stderr）

即使注入正常，**语法错误**的报错仍然是乱码，例如：

```text
[stderr]
if ( if ȱ
    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException
    + FullyQualifiedErrorId : IfStatementMissingCondition
```

原因是 PowerShell 会先解析整条 `-Command` 脚本，解析失败时任何 preamble（包括 DSH 自己那段 `[Console]::OutputEncoding`）都还没执行，宿主仍按系统 ANSI 代码页（936）写 stderr；收集器用 UTF-8 解码这些 GBK 字节，就出现 ``。

修复放在**读取层**：`subprocess.spawn` 返回的 handle 上，给 stderr 收集器换一个读取实现——先用原始字节做严格 UTF-8 解码，失败就按 GBK 解码再以 UTF-8 交付；正常 UTF-8 输出（不含替换字符）保持零开销原样返回。

实测：

```text
开关开: if (  →  “if (”后面的 if 语句中缺少条件。      （可读）
开关关: if (  →  if ( if ȱ        （乱码，与 DSH 原生行为一致）
后台任务里同样生效：job_output 读到的 stderr 也是可读中文
```

运行时错误（`Get-Item` 路径不存在、`throw '中文错误'`）本来就是 preamble 执行之后的 UTF-8 输出，不受影响。退出码语义也没有变化（`cmd /c exit 5` 之后 `$LASTEXITCODE=5`，`exit 3` 仍是 `[exit code: 3]`）。

### 3. 结论

| 路径 | 中文输出 | 来源 |
|---|---|---|
| 输入框选 **Git Bash** → 本插件 `bash` 工具 | UTF-8 | 本插件的 `chcp 65001` + locale |
| 输入框选 **PowerShell** → 原生 `pwsh` 的 `Write-Output` | UTF-8 | DSH 自带的 `ENCODING_PREAMBLE` |
| 输入框选 **PowerShell** → 原生 `pwsh` 的 `Get-Content` 读 UTF-8 文件 | UTF-8 | 本插件的 `subprocess.spawn` argv 注入 + 设置开关 |
| 输入框选 **PowerShell** → 原生 `pwsh` 里跑 `python` 等子进程 | UTF-8 | 本插件给 `pwsh` 子进程注入 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` |
| 输入框选 **PowerShell** → 语法错误（ParserError）的 stderr | UTF-8 | 本插件的 stderr 读取层 GBK 回退 |
| 在 `bash` 工具里再调用 `powershell.exe` / `cmd.exe` / `python` | UTF-8 | 本插件的 `chcp 65001` + locale |
| 任何一侧调用 `wsl.exe` | UTF-8 | 本插件注入 `WSL_UTF8=1` |

#### wsl.exe 的乱码

`wsl.exe` 默认按 **UTF-16LE** 输出，被 UTF-8 解码后中文必乱；社区常见的土办法 `| tr -d '\0'` 只对 ASCII 有效，中文照样坏。

正解是给 `wsl.exe` 设置环境变量 `WSL_UTF8=1`，让它直接输出 UTF-8。本插件在两条路径都注入了：

- 自定义 `bash` 工具的 `spawnSpec.env`；
- 原生 `pwsh` 的 `subprocess.spawn`（在 PowerShell 里调 `wsl.exe` 同样受益）。

实测（不用再写 `tr -d '\0'`）：

```text
$ wsl.exe --list --online | head -4
以下是可安装的有效分发的列表。
使用“wsl.exe --install <Distro>”安装。

NAME                            FRIENDLY NAME
```

Git Bash 与 PowerShell 两种模式都验证通过。

> 旧截图里出现 `Linux`、`bash 5.1.16` 和乱码，那是第一版误把 `C:\Windows\System32\bash.exe`（WSL 启动器）当成 Git Bash 的旧结果。
> 现在探测顺序会跳过 `System32`/`SysWOW64`/`WindowsApps`，并优先使用 `git.exe` 推导出的 `<Git>\bin\bash.exe`。

---

## 四、与 dsh-wsl-shift 联动（WSL 终端）

[dsh-wsl-shift](https://gitlab.com/xiaoyi19722006/dsh-wsl-shift) 提供「命令在 WSL 里跑」的执行器。两个插件都想要 `bash` 这个名字，因此约定分工：**本插件负责终端路由与选择器，WSL 只是选择器里的一个选项。**

### 选择器

| 模式 | 工具目录 | 命令实际执行在 |
|---|---|---|
| PowerShell | `pwsh` + `bash` | `pwsh` 在本机 PowerShell；`bash` 在本机 Git Bash（远端主机时在那台机器上） |
| Git Bash | `bash`（`pwsh` 隐藏） | Git Bash / MSYS2 |
| WSL | `bash`（dsh-wsl-shift 提供的定义） | WSL 发行版内 |

`bash` 现在**在所有终端模式下都注册**：这样「默认 PowerShell + 选中远端执行主机」也有可用的 shell。PowerShell 模式下两者并存——本机命令用 `pwsh`，`bash` 在本机退回 Git Bash、在远端主机上以 POSIX bash 执行；本机找不到 Git Bash 时，`bash` 会给出可操作的错误而不是静默改用 PowerShell。

WSL 选项**仅在 `dsh-wsl-shift` 就绪时出现**，标签带发行版名（例如 `WSL Ubuntu-26.04`）；就绪状态由 `/plugins/dsh-bash-env/terminal-state` 的 `wsl` 字段驱动。菜单打开期间每 2 秒轮询一次，所以对方晚就绪时不必重开面板或刷新页面——打开菜单后最多两秒 WSL 选项就会出现；菜单关闭即停止轮询，不开菜单不产生任何后台请求。

### 执行主机（execution host）

工具声明了 `host: 'bound'`，所以当会话选中远端执行主机时，`bash` 在**目标机器**上以 POSIX `bash` 执行，而不是退回本机、也不靠 ssh 转述。

| 会话的主机 | 终端模式 | `bash` 实际执行在 |
|---|---|---|
| `local` | Git Bash | Git Bash / MSYS2（本地分支，行为与之前完全一致） |
| `local` | PowerShell | Git Bash / MSYS2（本机找不到时给出可操作错误） |
| 远端（例如 `ssh-opi`） | 任意 | 目标机器上的 `/usr/bin/env bash -c`（远端分支，与终端模式无关） |

实现要点：

- 远端分支通过 `ctx.execHosts` 注册一段**自包含**函数（源码会被序列化后送到目标机器，只能引用参数与远端上下文），由目标机器执行，按字节预算保留各流尾部，并跳过 UTF-8 续字节以免截断中文；
- Git Bash 专属补丁**不进入远端分支**：`--noprofile --norc`、`chcp.com 65001`、`LANG/LC_ALL/PYTHONUTF8/WSL_UTF8` 都只作用于本地；远端使用守护进程自己的环境；
- 「必须 danger-full-access 才能启动 Git Bash」是 Windows 本地执行器的限制（Cygwin 命名管道），远端不检查；
- 沙箱策略随调用下发：模式原样传，`workspaceRoot` 换成**目标机器上的**目录；`danger-full-access` 且未指定目录时不传策略（不传即等价于该模式）；
- `workdir` 用远端路径语义：相对路径按 `exec.host.cwd`（会话在目标机器上的目录）解析；目录不存在时返回 `workdir "…" is not a directory on host "…"`；
- 后台任务绑定**启动时**选中的主机，之后切换主机不影响已在运行的 job；远端 job 被 kill 时，等目标机器确认进程结束后才落到 `killed`。

已知限制：

- **WSL 模式 + 远端主机 = `HOST_UNSUPPORTED`**：WSL 模式的 `bash` 由 `dsh-wsl-shift` 通过 `createTool` 提供，它的定义没有声明 `host: 'bound'`，所以选中远端主机时会被 DSH 拒绝。需要 `dsh-wsl-shift` 侧补上该声明；在此之前请先切回 `local` 主机，或把会话终端切换到 Git Bash / PowerShell 模式。
- `pwsh` 只在本机可用（官方 `tool-pwsh` 没有声明执行主机支持）：会话选中远端主机时请用 `bash`，调用 `pwsh` 会被 guard 拦下并给出提示。
- 远端截断不提供 spill 文件路径（本地会给出 `[output truncated; full output: <路径>]`），远端只提示 `[stdout truncated; earlier output was dropped on the execution host]`；
- 远端后台任务的输出在命令结束后一次性写入，`job_output` 在运行期间读不到中间输出（本地是拉取源，可以边跑边读）；
- 远端前台超时只中止本次 run（`awaitStop: false`），不会等待目标机器确认命令已停止，提示里会写明「命令可能仍在运行」；
- 远端不做 `chcp` / locale 注入（POSIX 不需要）。

### 握手

本插件启用时发布：

```js
globalThis.__DSH_BASH_ENV__ = {
  api: 1,
  active: true,        // 停用/卸载时置 false，对象保留
  version: '2.3.2',
  ownsTerminal: true,
  modes: ['pwsh', 'bash', 'wsl'],
}
```

对方读到 `active === true` 就不自己注册 `bash`，只提供 `createTool` 能力；本插件在选中 `wsl` 时调用 `api.createTool({ ctx, agent })` 拿到工具定义并注册，生命周期与其他模式统一。

### 降级

- 选 `wsl` 但对方未就绪 → 降级为 PowerShell，**保留**会话选择，等它 ready 后自动切回；
- `wsl` 模式运行中对方掉线 → 同样降级，下次对账重试；
- 未安装 / 未启用时 `/terminal wsl` 给出可操作提示，不静默失败。

### 已知冲突：同名 `bash`

如果 dsh-wsl-shift 处于**独立模式**（自己注册了 `bash`），本插件注册同名工具会撞上宿主的：

```text
Error: tool "bash" is already registered in this scope
```

症状很难察觉——选了 Git Bash，`bash` 跑的却是 WSL。本插件把这种撞名转成明确告警，并在 `/plugins/dsh-bash-env/agents` 里用 `conflict: true` 标出来：

```json
{"sessionId":"session-…","mode":"bash","conflict":true,"visible":{"bash":true,"pwsh":false}}
```

处理办法：重载或重启 dsh-wsl-shift，让它读到握手后退出独立模式。

### 实测（同一会话往返）

```text
wsl  → visible {bash:true, pwsh:false}   bash 工具: uname -s = Linux, pwd = /mnt/d/contribute/dsh-bash-env
bash → visible {bash:true, pwsh:false}   bash 工具: uname -s = MINGW64_NT-10.0-22631, MSYSTEM = MINGW64
pwsh → visible {bash:false, pwsh:true}   pwsh 工具: 5.1.22621.6133
```

三种模式往返切换都验证通过（`bash → wsl → bash`、`pwsh → bash → pwsh`）。

### 踩过的坑：缓存的工具定义会跨模式泄漏

第一版在 `record.toolDefinition` 上缓存了工具定义，切模式时没有作废。于是：

```text
选 Git Bash → 拿到的却是 WSL 执行器
  uname -s 返回 Linux
  WSL_DISTRO_NAME = Ubuntu-26.04
  甚至出现 wsl-shift 的 LD_PRELOAD 垫片崩溃：Bus error (core dumped) mkdir
```

但同一台机器上直接跑探测到的 `D:\Apps\Git\bin\bash.exe` 是正常的 `MINGW64_NT-10.0-22631`——这说明问题不在路径探测，而在复用了上一次模式的执行器。

修复：记录当前缓存属于哪种模式（`record.toolMode`），切模式时清空 `toolDefinition`；同时补一条对账——`bash` 模式却看不到 `bash`（注册丢了、被外部 restrict、旧实例撤销）就重新挂载。

> 排障提醒：在 WSL 模式下用 `curl` 访问 `127.0.0.1:<DSH 端口>` 会得到 `Empty reply from server`，从 Windows 侧请求则正常返回 200。别把它误判成宿主挂了。

---

## 五、已知限制

- **后台任务走 `ctx.jobs`**：需要组合里有 `ctx.jobs` 与 `job_output` / `job_list` / `job_kill`；缺少时 `run_in_background` 会明确报错。
- **必须完全访问**：`read-only` / `workspace-write` 下 Cygwin 无法启动；工具会直接报错并提示切换权限，不会悄悄退回无限制执行。
- **不是沙箱**：完全访问下命令以 Harness 进程权限运行；插件不提供额外的文件隔离。
- **全局替换是进程内全局**：在设置页开启后对所有 Agent 生效，包括子 Agent；设置页会显示警告。
- **UI 需要刷新一次**：新安装的 Client 模块要刷新页面才会出现选择器。
- **第三方原生程序可能自说自话**：如果某个程序内部强制使用 GBK/UTF-16 写文件或网络协议，工具层的 UTF-8 解码无法改变它；但常见的 cmd / PowerShell / Python / Git Bash 输出已统一为 UTF-8。

---

## 六、社区调查

写之前先查了同类插件，结论是“有类似实现，但没有一个同时提供「一个卡片 + 输入框旁按会话切换 + 设置页全局开关 + 明确警告」”：

1. **[Shingwha/dsh-gitbash](https://github.com/Shingwha/dsh-gitbash)** —— 最接近。自定义 `ctx.shell` 执行器，
   自动探测 Git for Windows，替换 PowerShell，并用 `tools.restrict({ deny: ['pwsh'] })` 移除每个 Agent 的 pwsh。
   要求 DSH `>= 0.2.2-rc.3`；当前桌面版是 `0.2.2-rc.1`。本插件借鉴了它的路径探测和“按 Agent 移除 pwsh”思路，
   但不再替换宿主 shell，避免启动竞态。
2. **[bainianlaoyao/bash-on-windows](https://github.com/bainianlaoyao/bash-on-windows)**（npm `windows-bash`，[dshbase 页面](https://dshbase.com/zh/plugins/bash-on-windows/)）——
   bundle patch 翻转宿主平面（启用 `tool-bash`、禁用 `tool-pwsh` / `pwsh-sandbox`），配派生预设；
   Windows 默认 `danger-full-access` + 审批 `never`。它是“全局唯一”语义，没有按会话开关。
3. **[yjjnls/dsh-opensandbox](https://github.com/yjjnls/dsh-opensandbox)** —— 把 bash 放进 OpenSandbox 执行，
   解决隔离问题，不是“Windows 上换掉 PowerShell”。
4. **[deepseek-harness Discussion #2051](https://github.com/deepseek-ai/deepseek-harness/discussions/2051)** ——
   标题是“自称万物都是插件的 dsh 无法替换 pwsh”，说明 Web 表面把终端工具行交给预设挂载，
   只改宿主平面不够。本插件绕开了这个结构：不改宿主，只在 Agent 作用域注册工具。

关于 WorkBuddy：它的 Windows 桌面端确实同时有 Bash 与 PowerShell 两个工具通道，并自带/捆绑 bash 运行时
（社区 issue 里能看到 “Bash 工具 PATH 缺失” 这类报错），不是把 PowerShell 换掉。
本插件不捆绑 bash，直接复用系统的 Git for Windows，所以体积小、`C:\` 与 `/c/` 路径天然互通。

---

## 七、开发与验证

```bash
node --check index.js
node --check shell.js
node --check tool.js
node --check client.js
```

本机已验证：

- `uname -s` → `MINGW64_NT-10.0-22631`
- `echo $BASH_VERSION` → `5.2.37(1)-release`
- `cygpath` 可用，`pwd` 默认为会话工作目录 `D:\contribute\dsh-bash-env`
- 非零退出码与 stderr 渲染正确：`[stderr] ... [exit code: 3]`
- `workdir` 相对路径正确解析
- 后台任务：`run_in_background: true` 返回 `bash-...` job id；`job_list` 显示 completed；完成通知包含 `bg-done` 与中文；`job_kill` 后 `job_output` 显示 killed
- 托管环境变量可用：`DSH_SESSION_ID` / `DSH_HOME` / `DSH_PROFILE` / `DSH_SHELL`
- 本插件 `bash` 工具内：`powershell.exe` / `cmd.exe` / `python` 的中文输出均为 UTF-8
- 原生 `pwsh` 工具：`Write-Output '中文来自原生 pwsh 工具'` 正常，`[Console]::OutputEncoding` 与 `$OutputEncoding` 均为 `utf-8`
- 原生 `pwsh` 工具：`Get-Content -TotalCount 4 locale\zh.json`（不带 `-Encoding`）输出正确中文
- 原生 `pwsh` 工具：`[Environment]::CommandLine` 含本插件 preamble（开关开启时），开关关闭后不含
- 显示层干净：同一调用的 `tool/call` 参数与 `job/registered` label 都只有模型原始命令，无 preamble
- 设置开关即时生效（进程级共享状态，无需重启插件）
- 选择器状态路由可用：`GET /plugins/dsh-bash-env/terminal-state?session=<id>` 返回 `{"mode":"bash","scope":"session"}`
- Agent 诊断路由可用：`GET /plugins/dsh-bash-env/agents` 返回每个在线 Agent 的模式与 `bash`/`pwsh` 可见性
- 会话切换路由可用：`POST /plugins/dsh-bash-env/session-mode` 与选择器同路径，返回切换后 `visible` 与 `registrations`
- 真实往返（问题会话 `session-49c1bbdf…`）：`bash` → `visible {bash:true, pwsh:false}`、`registrations:3`；再切回 `pwsh` → `visible {bash:false, pwsh:true}`、`registrations:1`（仅剩 PowerShell 提示段）
- 切换后系统提示带有对应终端说明（Git Bash 模式声明无 `pwsh`，PowerShell 模式声明无 `bash`）
- 跨会话实测（`session-49c1bbdf…`）：`request/header` 显示 `bash=false, pwsh=true`，而模型仍发出 `bash` 调用 → 由兜底转成 `pwsh`，返回 `verify-note C:\Users\xiaoy\Documents\deepseek-harness\default-workspace` 并附带说明行
- 同一会话真实证明：模型发出的工具名与宿主实际执行的工具可以不同，兜底生效后命令确实执行
- `wsl.exe` 中文：注入 `WSL_UTF8=1` 后，`wsl.exe --list --online` 在 Git Bash 与 PowerShell 两侧都输出可读中文，无需 `tr -d '\0'`
- 同一进程内多会话并存时，模式互不影响：pwsh 会话 `bash:false`、`pwsh:true`；bash 会话 `bash:true`、`pwsh` 被隐藏（`visible:false`，`known:true`）
- Git Bash ↔ PowerShell 往返切换实测：切换后工具目录即时更新，切回 PowerShell 时 `pwsh` 恢复可用，无需重启 DSH
- 设置读写可用：`GET/POST /plugins/dsh-bash-env/settings`
- 路径检测可用：`GET /plugins/dsh-bash-env/detect?path=<abs bash.exe>` 返回 `{"ok":true,"path":"D:\\Apps\\Git\\bin\\bash.exe"}`
- 设置页已注册到 `settings.section`，标签为「Git Bash 终端」
- Client boot graph 已包含 `dsh-bash-env`（locale / ui-conversation / ui-commands / api-remotes 依赖齐全）
- 宿主 `sessionController` 保持 active，不再出现历史加载失败

仍需在 GUI 里刷新页面确认选择器/设置页的实际渲染位置。

### 诊断脚本

`tools/` 下有几个只用于本地排查的脚本（不包含在发布包里）：

```bash
node tools/read-session-log.mjs <session.v4.jsonl.zstd> [needle]
node tools/list-session-events.mjs <session.v4.jsonl.zstd>
node tools/dump-tool-calls.mjs <session.v4.jsonl.zstd> pwsh 3
node tools/dump-jobs.mjs <session.v4.jsonl.zstd>
```

用来确认「工具参数 / job label 是否被注入污染」这类显示层问题。
