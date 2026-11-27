// 诊断辅助：把 DSH 的 session.v4.jsonl.zstd（多帧拼接）解码成文本并做检索。
// 用法：node tools/read-session-log.mjs <file.zstd> [needle]
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
const needle = process.argv[3] ?? ''
if (file === undefined) {
  console.error('usage: node tools/read-session-log.mjs <file.zstd> [needle]')
  process.exit(2)
}

const buf = readFileSync(file)
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const offsets = []
for (let i = buf.indexOf(magic); i >= 0; i = buf.indexOf(magic, i + 4)) offsets.push(i)

const parts = []
for (let index = 0; index < offsets.length; index += 1) {
  const start = offsets[index]
  const end = index + 1 < offsets.length ? offsets[index + 1] : buf.length
  try {
    parts.push(zstdDecompressSync(buf.subarray(start, end)).toString('utf8'))
  } catch (error) {
    parts.push(`[frame ${index} failed: ${String(error)}]`)
  }
}

const text = parts.join('')
const lines = text.split('\n').filter((line) => line.length > 0)
console.log(`frames=${offsets.length} chars=${text.length} lines=${lines.length}`)
if (needle.length === 0) {
  console.log(lines.slice(-3).join('\n').slice(0, 2000))
} else {
  const hits = lines.filter((line) => line.includes(needle))
  console.log(`hits=${hits.length}`)
  for (const hit of hits.slice(0, 3)) console.log(hit.slice(0, 1200), '\n---')
}