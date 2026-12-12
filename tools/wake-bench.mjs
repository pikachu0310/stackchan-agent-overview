// node tools/wake-bench.mjs [--baseline] [--group far] [--cache DIR] [--details] [--extra]
// test-client.mjs と同じ 16 kHz/60 ms Opus。起動した子の一時ポート以外には接続しない。
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import WebSocket from 'ws'
import OpusScript from 'opusscript'

const { values: opt } = parseArgs({ options: {
  baseline: { type: 'boolean' },
  group: { type: 'string' }, cache: { type: 'string' }, details: { type: 'boolean' }, extra: { type: 'boolean' }
} })
const groups = ['quiet', 'far', 'noise', 'talk', 'music', 'tv']
if (opt.group && !groups.includes(opt.group)) throw Error('--group は ' + groups.join(' / '))
const RATE = 16000, FRAME = 960
const voices = [
  [3, 1, 'スタックちゃん', 'スタッフさん、今何時ですか。'],
  [8, 1.25, 'スタックちゃん、今何時？', 'スタンプを押してね。'],
  [2, 0.85, 'ねえスタックちゃん', 'アタックチャンスです。'],
  [1, 1.1, 'スタックちゃん、聞こえる？', 'さっきのチャンネルに戻して。'],
  [10, 1.15, 'スタックちゃん、おはよう。', 'スタッフさん。'],
  [9, 0.95, 'スタックちゃん', 'サッカー中継を見よう。']
]
const background = '今日の特集は町の小さなパン屋さんです。朝早くから行列ができるそうですよ。焼きたての香りがこちらにも届きます。お店の人気商品は何でしょうか。'
const samples = new Map()
async function voice(text, speaker, speedScale) {
  const key = createHash('sha256').update(JSON.stringify([1, text, speaker, speedScale])).digest('hex')
  if (samples.has(key)) return samples.get(key)
  const file = opt.cache && join(opt.cache, key + '.pcm')
  let pcm
  if (file && existsSync(file)) pcm = readFileSync(file)
  else {
    const post = async (path, body) => {
      const r = await fetch('http://127.0.0.1:50021/' + path, { method: 'POST', body,
        headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000) })
      if (!r.ok) throw Error('VOICEVOX HTTP ' + r.status)
      return r
    }
    const q = await (await post('audio_query?speaker=' + speaker + '&text=' + encodeURIComponent(text))).json()
    const res = await post('synthesis?speaker=' + speaker, JSON.stringify({ ...q, speedScale,
      outputSamplingRate: RATE, outputStereo: false, prePhonemeLength: 0, postPhonemeLength: 0 }))
    const wav = Buffer.from(await res.arrayBuffer()), pos = wav.indexOf('data')
    if (pos < 0 || wav.readUInt32LE(24) !== RATE) throw Error('想定外の WAV')
    pcm = wav.subarray(pos + 8, pos + 8 + wav.readUInt32LE(pos + 4))
    if (file) writeFileSync(file, pcm, { flag: 'wx' })
  }
  const data = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2))
  samples.set(key, data)
  return data
}
function mix(out, input, rms, at = 0) {
  const gain = rms / Math.sqrt(input.reduce((v, x) => v + x * x, 0) / input.length)
  if (!Number.isFinite(gain)) throw Error('無音または不正な試験音')
  for (let i = 0; i < input.length && i + at < out.length; i++) out[at + i] += input[i] * gain
}
function music(i) {
  const t = i / RATE, beat = t * 3, hz = [330, 392, 494, 440, 392, 330, 294, 262][Math.floor(beat) % 8]
  return Math.sin(2 * Math.PI * hz * t) * Math.exp(-2 * (beat % 1)) + 0.5 * Math.sin(2 * Math.PI * 131 * t)
}
async function clip(group, id, positive) {
  const [speaker, speed, yes, no] = voices[id]
  const speech = await voice(positive ? yes : no, speaker, speed)
  const tv = group === 'tv'
  const start = Math.round(RATE * (tv ? [2, 4.15, 5.1, 2.4, 3.2, 4.5][id] : 0.6))
  const n = tv ? RATE * 10 : start + speech.length + RATE * 0.2
  const out = new Float32Array(Math.ceil((n + RATE * 1.5) / FRAME) * FRAME)
  let seed = 20261212 + id
  const noise = Float32Array.from({ length: n }, () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32) - 0.5)
  mix(out, noise, group === 'noise' ? 300 : 45)
  if (group === 'music') mix(out, Float32Array.from({ length: n }, (_, i) => music(i)), 340)
  if (tv || group === 'talk') mix(out.subarray(0, n), await voice(background, 0, 1.05), tv ? 550 : 320)
  mix(out, speech, { quiet: 900, far: 170, noise: 500, talk: 720, music: 540, tv: 1100 }[group], start)
  const pcm = Buffer.alloc(out.length * 2)
  out.forEach((x, i) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x))), i * 2))
  return { pcm, start, digest: createHash('sha256').update(pcm).digest('hex').slice(0, 10) }
}

async function runOne(port, token, { pcm, start, digest }) {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/xiaozhi/v1/', { headers: {
    Authorization: 'Bearer ' + token, 'Protocol-Version': '1', 'Device-Id': 'wake-bench'
  } })
  const enc = new OpusScript(RATE, 1, OpusScript.Application.VOIP)
  const send = o => ws.send(JSON.stringify(o))
  let first, decision, ack = 'ピコン', t0
  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(10000) })
    const done = new Promise((resolve, reject) => {
      ws.on('error', reject).on('close', () => reject(Error('試験中に切断')))
      ws.on('message', (d, binary) => {
        if (binary) { first ??= performance.now(); return }
        const m = JSON.parse(d)
        if (m.type === 'stt') decision ??= performance.now()
        if (m.type === 'tts' && m.state === 'sentence_start') ack = 'はーい'
        if (m.type === 'bench_done') resolve(m)
      })
    })
    done.catch(() => {})
    send({ type: 'hello', version: 1, transport: 'websocket',
      audio_params: { format: 'opus', sample_rate: RATE, channels: 1, frame_duration: 60 } })
    send({ type: 'listen', state: 'start', mode: 'auto' })
    t0 = performance.now()
    for (let i = 0; i < pcm.length && !decision; i += FRAME * 2) {
      const chunk = Buffer.from(enc.encode(pcm.subarray(i, i + FRAME * 2), FRAME))
      const wait = t0 + (i / 2 + FRAME) / RATE * 1000 - performance.now()
      if (wait > 0) await delay(wait)
      if (ws.readyState !== WebSocket.OPEN) throw Error('試験中に切断')
      ws.send(chunk)
    }
    send({ type: 'bench_end' }) // 強制終話はせず、通常の無音判定と非同期の文字起こしを待つ
    const timer = setTimeout(() => ws.terminate(), 210000)
    const result = await done.finally(() => clearTimeout(timer))
    if (result.failed) throw Error('Whisper 失敗 ' + result.failed + '。集計中止')
    if (!!decision !== !!first) throw Error('合図の声が届きません。集計中止')
    const origin = t0 + start / RATE * 1000
    const early = decision != null && decision < origin
    const reason = first ? (early ? '呼ぶ前に反応' : ack) : result.unfinished ? '終話せず'
      : !result.transcribed ? '音量・長さ' : result.transcribed === result.empty ? '認識なし' : '名前不一致'
    return { digest, reason, wake: !!first, early, seconds: first ? (first - origin) / 1000 : null,
      voiced: result.voiced, preview: !!result.preview }
  } finally { enc.delete(); ws.terminate() }
}

function summary(rows) {
  const pos = rows.filter(x => x.positive), neg = rows.filter(x => !x.positive)
  const hit = pos.filter(x => x.wake && !x.early), fp = neg.filter(x => x.wake)
  const rate = (n, d) => n + '/' + d + ' (' + (100 * n / d).toFixed(1) + '%)'
  return { 起きた: rate(hit.length, pos.length), 誤って起きた: rate(fp.length, neg.length),
    平均秒: hit.length ? (hit.reduce((s, x) => s + x.seconds, 0) / hit.length).toFixed(2) : '—',
    音量不足: pos.filter(x => x.reason === '音量・長さ').length, 途中検出: hit.filter(x => x.preview).length,
    呼ぶ前: pos.filter(x => x.early).length }
}

async function main() {
  if (opt.cache) mkdirSync(opt.cache, { recursive: true })
  const cwd = mkdtempSync(join(tmpdir(), 'stackchan-wake-'))
  const args = opt.baseline ? ['--wake-bench', '--baseline'] : ['--wake-bench']
  const child = fork(new URL('../server.mjs', import.meta.url), args, {
    cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, STACKCHAN_PORT: '0', STACKCHAN_HOST: '127.0.0.1', GEMINI_API_KEY: '' }
  })
  const exit = once(child, 'exit')
  try {
    const [{ port }] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(30000) }),
      exit.then(() => { throw Error('試験サーバーが停止') })])
    if (!Number.isInteger(port) || port === 8003 || port < 1024) throw Error('専用ポートを確認できません')
    const token = readFileSync(join(cwd, 'data', 'token.txt'), 'utf8').trim()
    console.log(opt.baseline ? '変更前' : '現行', '試験専用 127.0.0.1:' + port)
    const all = [], table = {}
    for (const group of groups.filter(g => !opt.group || opt.group === g)) {
      const rows = []
      for (const id of opt.extra ? [4, 5] : [0, 1, 2, 3]) {
        for (const positive of [true, false]) {
          const row = await runOne(port, token, await clip(group, id, positive))
          rows.push({ ...row, positive })
          if (opt.details) console.log(group, id, positive ? '+' : '-', row.digest, row.reason, row.seconds?.toFixed(3) ?? '-', row.voiced, row.preview ? '途中' : '')
        }
      }
      all.push(...rows)
      table[group] = summary(rows)
      console.log(group, table[group].起きた, table[group].誤って起きた)
    }
    console.table({ ...table, 合計: summary(all) })
    console.log('試験音の照合用', createHash('sha256').update(all.map(x => x.digest).join()).digest('hex').slice(0, 16))
  } finally {
    if (child.connected) child.disconnect()
    await exit
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1 })
