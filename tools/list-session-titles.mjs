// 诊断辅助：扫描所有会话日志，列出 sessionId → 标题，用于把 UI 里的会话映射到 id。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const root = process.argv[2]
const needle = process.argv[3] ?? ''
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function decodeFile(file) {
  const buf = readFileSync(file)
  const offsets = []
  for (let i = buf.indexOf(magic); i >= 0; i = buf.indexOf(magic, i + 4)) offsets.push(i)
  const parts = []
  for (let index = 0; index < offsets.length; index += 1) {
    const start = offsets[index]
    const end = index + 1 < offsets.length ? offsets[index + 1] : buf.length
    try {
      parts.push(zstdDecompressSync(buf.subarray(start, end)).toString('utf8'))
    } catch {
      // 坏帧跳过
    }
  }
  return parts.join('')
}

for (const workspace of readdirSync(root)) {
  const workspaceDir = join(root, workspace)
  let entries
  try {
    if (!statSync(workspaceDir).isDirectory()) continue
    entries = readdirSync(workspaceDir)
  } catch {
    continue
  }
  for (const entry of entries) {
    const file = join(workspaceDir, entry, 'session.v4.jsonl.zstd')
    let text
    try {
      text = decodeFile(file)
    } catch {
      continue
    }
    let title
    for (const line of text.split('\n')) {
      if (line.length === 0 || !line.includes('session/title')) continue
      try {
        const record = JSON.parse(line)
        if (record.type === 'session/title') title = record.data?.title ?? title
      } catch {
        // 忽略坏行
      }
    }
    if (title === undefined) continue
    if (needle.length > 0 && !title.includes(needle)) continue
    console.log(`${entry}\t${workspace}\t${title}`)
  }
}