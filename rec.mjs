// 直前 30 分の録音（12/15 本人「2A」）。音は PC のメモリーの中だけに置き、30 分より前は捨てる。
// 「今の残して」と言われたときだけ data/recordings/ に書く。外へは送らない。サーバーを起動し直すと、覚えている分は消える。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'

const RATE = 16000, KEEP_MIN = 30, FORGET_MIN = 10
const MAX_GAP = 5000 // スタックちゃんが話している間などの録れない間は無音で埋める。長い中断は 5 秒に縮める
export function createRecorder({ log, paused = () => false, dir = 'data/recordings', file = 'data/rec.json', now = Date.now }) {
  let on = true, q = []
  try { if (existsSync(file)) on = JSON.parse(readFileSync(file, 'utf8')).on !== false } catch (e) { on = false; log('録音の設定を読めないので止めた', e.message) }
  const trim = () => { const old = now() - KEEP_MIN * 60_000; let i = 0; while (i < q.length && q[i].t < old) i++; if (i) q.splice(0, i) }
  const active = () => on && !paused()
  function set(v) {
    on = v
    if (!v) q = []
    writeFileSync(file, JSON.stringify({ on }))
    log(v ? '録音を始めた' : '録音を止めて、覚えていた分を捨てた')
  }
  function push(pcm) { if (active()) q.push({ t: now(), pcm }) }
  function build(from) {
    const out = []
    let last
    for (const { t, pcm } of q) {
      if (t < from) continue
      const gap = last === undefined ? 0 : t - last - pcm.length / 2 / RATE * 1000
      if (gap > 300) out.push(Buffer.alloc(Math.round(Math.min(gap, MAX_GAP) * RATE / 1000) * 2))
      out.push(pcm)
      last = t
    }
    return Buffer.concat(out)
  }
  async function save(minutes = KEEP_MIN) {
    trim()
    const pcm = build(now() - Math.min(KEEP_MIN, Math.max(1, minutes)) * 60_000)
    if (pcm.length < RATE * 2) return null
    mkdirSync(dir, { recursive: true })
    const base = `${dir}/${new Date(now()).toLocaleString('sv').replace(/[: ]/g, '-')}`
    let path = `${base}.m4a`
    const ok = await new Promise(done => {
      const p = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '48k', path], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
      p.on('error', () => done(false)).on('exit', code => done(code === 0))
      p.stdin.on('error', () => {})
      p.stdin.end(pcm)
    })
    if (!ok) { // ffmpeg が使えないときは WAV のまま残す
      try { unlinkSync(path) } catch {}
      path = `${base}.wav`
      const h = Buffer.alloc(44)
      h.write('RIFF'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
      h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
      writeFileSync(path, Buffer.concat([h, pcm]))
    }
    const sec = Math.round(pcm.length / 2 / RATE)
    log('録音を残した', path, `${sec} 秒`)
    return { path, sec }
  }
  function forget() { // 直前の 10 分を捨てる。その間に残したファイルも消す
    const from = now() - FORGET_MIN * 60_000
    q = q.filter(x => x.t < from)
    let files = 0
    if (existsSync(dir)) for (const f of readdirSync(dir)) if (/^\d{4}-[\d-]+\.(?:m4a|wav)$/.test(f) && statSync(`${dir}/${f}`).mtimeMs >= from) { unlinkSync(`${dir}/${f}`); files++ }
    log('直前の録音を捨てた', `ファイル ${files}`)
    return files
  }
  return { push, save, forget, set, trim, active, on: () => on, seconds: () => Math.round(q.reduce((n, x) => n + x.pcm.length, 0) / 2 / RATE) }
}
