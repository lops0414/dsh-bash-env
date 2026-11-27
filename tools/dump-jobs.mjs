// 诊断辅助：打印 job/registered / job/settled 事件，确认 job label 是否带 preamble。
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

const jobs = []
for (const line of parts.join('').split('\n')) {
  if (line.length === 0 || !line.includes('job/registered')) continue
  let record
  try {
    record = JSON.parse(line)
  } catch {
    continue
  }
  if (record.type !== 'job/registered') continue
  jobs.push(record.data)
}
console.log('job/registered count', jobs.length)
for (const data of jobs.slice(-4)) console.log(JSON.stringify(data).slice(0, 500), '\n---')