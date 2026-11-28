// 诊断辅助：打印某会话最近若干条 tool/call 与 tool/result，用于还原实际发生了什么。
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
const limit = Number(process.argv[3] ?? 12)
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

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
    // 跳过坏帧
  }
}

const rows = []
for (const line of parts.join('').split('\n')) {
  if (line.length === 0) continue
  let record
  try {
    record = JSON.parse(line)
  } catch {
    continue
  }
  if (record.type === 'tool/call') {
    const data = record.data ?? {}
    rows.push({ seq: record.seq, kind: 'call', name: data.name, args: String(data.arguments ?? '').slice(0, 120) })
  } else if (record.type === 'tool/result') {
    const data = record.data ?? {}
    const blocks = data.result?.content ?? data.content ?? []
    const text = Array.isArray(blocks) ? blocks.map((b) => b?.text ?? '').join('\n') : ''
    rows.push({
      seq: record.seq,
      kind: 'result',
      name: data.name ?? '',
      isError: data.result?.isError ?? data.isError ?? false,
      text: text.slice(0, 220).replace(/\s+/g, ' '),
    })
  }
}

for (const row of rows.slice(-limit)) {
  if (row.kind === 'call') console.log(`#${row.seq} CALL ${row.name} ${row.args}`)
  else console.log(`#${row.seq} RES  ${row.name} error=${row.isError} :: ${row.text}`)
}