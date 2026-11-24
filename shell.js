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

/**
 * Git Bash `bash.exe` 的候选路径：常见安装位置优先，再从 PATH 推导。
 * 跳过 PATH 中名为 WindowsApps 的 WSL 执行别名。
 */
export function candidateGitBashPaths(env = process.env) {
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
  const programFilesX86 = env['ProgramFiles(x86)']
  const localAppData = env.LOCALAPPDATA
  const wellKnown = [join(programFiles, 'Git', 'bin', 'bash.exe')]
  if (programFilesX86 !== undefined) wellKnown.push(join(programFilesX86, 'Git', 'bin', 'bash.exe'))
  if (localAppData !== undefined) wellKnown.push(join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'))

  // 先收集由 git.exe 推导出的安装根，再考虑 PATH 里裸的 bash.exe。
  // 这样不会被 C:\Windows\System32\bash.exe（WSL 启动器）抢先。
  const derived = []
  const direct = []
  for (const entry of (env.PATH ?? '').split(';')) {
    const trimmed = entry.trim().replace(/^"|"$/g, '')
    if (trimmed.length === 0) continue
    if (candidateExists(join(trimmed, 'git.exe'))) derived.push(join(dirname(trimmed), 'bin', 'bash.exe'))
    if (!/windowsapps|system32|syswow64/i.test(trimmed)) direct.push(join(trimmed, 'bash.exe'))
  }
  return [...wellKnown, ...derived, ...direct]
}

/**
 * 解析要启动的 bash.exe。
 * @returns Windows 上第一个存在的 Git Bash；非 Windows 返回 PATH 中的 `bash`。
 * @throws Windows 上找不到 Git for Windows 时抛出可操作的错误。
 */
export function resolveGitBashPath(configured, env = process.env, platform = process.platform) {
  if (configured !== undefined && configured.length > 0) return configured
  if (platform !== 'win32') return 'bash'
  const seen = new Set()
  for (const candidate of candidateGitBashPaths(env)) {
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (candidateExists(candidate)) return candidate
  }
  throw new Error(
    'dsh-bash-env: 没有找到 Git Bash (bash.exe)。请安装 Git for Windows，或设置环境变量 DSH_GIT_BASH 指向 bash.exe。',
  )
}
