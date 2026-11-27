// 诊断辅助：导出最近 N 条 tool/call 记录的 name + 参数片段，用于确认显示层数据来源。
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
const wanted = process.argv[3] ?? 'pwsh'
const limit = Number(process.argv[4] ?? 5)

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

const calls = []
for (const line of parts.join('').split('\n')) {
  if (line.length === 0) continue
  let record
  try {
    record = JSON.parse(line)
  } catch {
    continue
  }
  if (record.type !== 'tool/call') continue
  const data = record.data ?? {}
  const name = data.name ?? data.call?.name
  if (name !== wanted) continue
  calls.push(data)
}

for (const data of calls.slice(-limit)) {
  const args = data.arguments ?? data.call?.arguments
  console.log(JSON.stringify({ seqish: data.callId ?? data.id, arguments: typeof args === 'string' ? args.slice(0, 400) : args }, null, 2))
  console.log('---')
}