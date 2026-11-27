// 诊断辅助：列出 session log 里的事件类型，便于定位 tool call 记录。
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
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
  } catch {
    // 跳过坏帧
  }
}

const counts = new Map()
for (const line of parts.join('').split('\n')) {
  if (line.length === 0) continue
  let record
  try {
    record = JSON.parse(line)
  } catch {
    continue
  }
  counts.set(record.type, (counts.get(record.type) ?? 0) + 1)
}
for (const [type, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(count, type)