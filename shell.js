import { execFileSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** lstat 不跟随重解析点，避免 WindowsApps 的 WSL 别名冒充 Git Bash。 */
function candidateExists(candidate) {
  try {
    const stat = lstatSync(candidate)
    return stat.isFile() || stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** 运行 `bash.exe --version`，确认它真的是 Git Bash / MSYS，而不是 WSL。 */
function isGitBash(candidate) {
  try {
    const output = execFileSync(candidate, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return /mingw|msys/i.test(output)
  } catch {
    return false
  }
}

/** PATH 分隔符按 Windows 处理；同时兼容传入对象里 `Path` 大小写不同的情况。 */
function pathEntries(env) {
  return (env.PATH ?? env.Path ?? '').split(';')
}

/** 常见安装位置：系统级、用户级、Scoop、Chocolatey。 */
function wellKnownGitBashPaths(env) {
  const programFiles = env.ProgramFiles ?? env.ProgramW6432 ?? 'C:\\Program Files'
  const programFilesX86 = env['ProgramFiles(x86)']
  const localAppData = env.LOCALAPPDATA
  const userProfile = env.USERPROFILE
  const programData = env.ProgramData ?? 'C:\\ProgramData'
  const candidates = [
    join(programFiles, 'Git', 'bin', 'bash.exe'),
    join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'),
  ]
  if (programFilesX86 !== undefined) {
    candidates.push(join(programFilesX86, 'Git', 'bin', 'bash.exe'))
    candidates.push(join(programFilesX86, 'Git', 'usr', 'bin', 'bash.exe'))
  }
  if (localAppData !== undefined) {
    candidates.push(join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'))
    candidates.push(join(localAppData, 'Programs', 'Git', 'usr', 'bin', 'bash.exe'))
  }
  if (userProfile !== undefined) {
    candidates.push(join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'))
    candidates.push(join(userProfile, 'scoop', 'apps', 'git', 'current', 'usr', 'bin', 'bash.exe'))
  }
  candidates.push(join(programData, 'chocolatey', 'lib', 'git', 'tools', 'git', 'bin', 'bash.exe'))
  return candidates
}

/**
 * 从 PATH 推导：`git.exe` 通常位于 `<install>\cmd\git.exe`，
 * 因此 `<install>\bin\bash.exe` 和 `<install>\usr\bin\bash.exe` 是可信候选。
 */
function pathGitBashCandidates(env) {
  const derived = []
  const direct = []
  for (const entry of pathEntries(env)) {
    const trimmed = entry.trim().replace(/^"|"$/g, '')
    if (trimmed.length === 0) continue
    if (candidateExists(join(trimmed, 'git.exe'))) {
      derived.push(join(dirname(trimmed), 'bin', 'bash.exe'))
      derived.push(join(dirname(trimmed), 'usr', 'bin', 'bash.exe'))
    }
    // 裸 bash.exe 只作为最后手段，并会做 MSYS 校验；先排除 WSL 的系统目录。
    if (!/windowsapps|system32|syswow64/i.test(trimmed)) direct.push(join(trimmed, 'bash.exe'))
  }
  return { derived, direct }
}

/**
 * 查询 Git for Windows 写进注册表的 InstallPath。
 * 注册表输出在中文 Windows 上可能是 ANSI；路径通常是 ASCII，失败就跳过。
 */
function registryGitRoots() {
  if (process.platform !== 'win32') return []
  const keys = [
    'HKLM\\SOFTWARE\\GitForWindows',
    'HKLM\\SOFTWARE\\WOW6432Node\\GitForWindows',
    'HKCU\\SOFTWARE\\GitForWindows',
  ]
  const roots = []
  for (const key of keys) {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/v', 'InstallPath'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const match = /InstallPath\s+REG_SZ\s+(.+)/i.exec(output)
      if (match !== null) {
        const root = match[1].trim()
        if (root.length > 0) roots.push(root)
      }
    } catch {
      // 没有这个注册表项就换下一个。
    }
  }
  return roots
}

/**
 * 用 `git --exec-path` 反推安装根。
 * 输出形如 `<install>/mingw64/libexec/git-core` 或 `<install>/libexec/git-core`，
 * 向上一层层找 `bin/bash.exe`，同时兼容自定义安装目录。
 */
function gitExecPathBash() {
  try {
    const output = execFileSync('git', ['--exec-path'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let directory = output.trim()
    if (directory.length === 0) return undefined
    for (let depth = 0; depth < 6; depth += 1) {
      directory = dirname(directory)
      const candidate = join(directory, 'bin', 'bash.exe')
      if (candidateExists(candidate)) return candidate
      const usrCandidate = join(directory, 'usr', 'bin', 'bash.exe')
      if (candidateExists(usrCandidate)) return usrCandidate
    }
  } catch {
    // PATH 上没有 git 就跳过。
  }
  return undefined
}

/**
 * 兼容旧调用：返回按可信度排序的候选列表。
 * 前三个来自注册表 / git.exe / 常见安装位置，最后的裸 bash 需要 MSYS 校验。
 */
export function candidateGitBashPaths(env = process.env) {
  const candidates = []
  const seen = new Set()
  const push = (candidate) => {
    if (candidate === undefined || candidate.length === 0) return
    const key = candidate.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(candidate)
  }
  for (const root of registryGitRoots()) {
    push(join(root, 'bin', 'bash.exe'))
    push(join(root, 'usr', 'bin', 'bash.exe'))
  }
  push(gitExecPathBash())
  for (const candidate of wellKnownGitBashPaths(env)) push(candidate)
  const { derived, direct } = pathGitBashCandidates(env)
  for (const candidate of derived) push(candidate)
  for (const candidate of direct) push(candidate)
  return candidates
}

/**
 * 解析要启动的 bash.exe。没有硬编码任何机器相关的安装路径：
 *
 * 1. `DSH_GIT_BASH` 显式覆盖；
 * 2. 注册表 `HKLM/HKCU\SOFTWARE\GitForWindows` 的 InstallPath；
 * 3. `git --exec-path` 反推安装根；
 * 4. Program Files / Program Files (x86) / LocalAppData / Scoop / Chocolatey；
 * 5. PATH 中 `git.exe` 所在目录的上一级 `bin\bash.exe`；
 * 6. PATH 里裸的 `bash.exe`，但必须通过 `--version` 的 MSYS/MINGW 校验（排除 WSL）。
 *
 * @param configured 显式配置的路径，原样信任。
 * @param env 环境变量来源，便于测试。
 * @param platform 平台，便于测试。
 * @returns Windows 上第一个可用的 Git Bash；非 Windows 返回 PATH 中的 `bash`。
 * @throws Windows 上找不到 Git for Windows 时抛出可操作的错误。
 */
export function resolveGitBashPath(configured, env = process.env, platform = process.platform) {
  if (configured !== undefined && configured.length > 0) return configured
  if (platform !== 'win32') return 'bash'

  const searched = []
  const seen = new Set()
  const tryCandidate = (candidate, requireGitBash) => {
    if (candidate === undefined || candidate.length === 0) return undefined
    const key = candidate.toLowerCase()
    if (seen.has(key)) return undefined
    seen.add(key)
    searched.push(candidate)
    if (!candidateExists(candidate)) return undefined
    if (requireGitBash && !isGitBash(candidate)) return undefined
    return candidate
  }

  // 可信来源：注册表、git.exe、常见安装目录、PATH 中 git.exe 推导。
  for (const root of registryGitRoots()) {
    const found = tryCandidate(join(root, 'bin', 'bash.exe'), false) ?? tryCandidate(join(root, 'usr', 'bin', 'bash.exe'), false)
    if (found !== undefined) return found
  }
  const fromGit = tryCandidate(gitExecPathBash(), false)
  if (fromGit !== undefined) return fromGit
  for (const candidate of wellKnownGitBashPaths(env)) {
    const found = tryCandidate(candidate, false)
    if (found !== undefined) return found
  }
  const { derived, direct } = pathGitBashCandidates(env)
  for (const candidate of derived) {
    const found = tryCandidate(candidate, false)
    if (found !== undefined) return found
  }

  // 最后的裸 bash.exe：必须确认是 MSYS/MINGW，不能是 WSL。
  for (const candidate of direct) {
    const found = tryCandidate(candidate, true)
    if (found !== undefined) return found
  }

  throw new Error(
    `dsh-bash-env: 没有找到 Git Bash (bash.exe)。请安装 Git for Windows，或设置环境变量 DSH_GIT_BASH 指向 bash.exe。已尝试：${searched.slice(0, 12).join(' | ')}`,
  )
}
