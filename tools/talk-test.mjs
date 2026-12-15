// 会話の終わり方・ゲーム中・直前の録音をためす: node tools/talk-test.mjs
// 一時フォルダーに写したサーバーを別の口で動かし、本体のふりをして VOICEVOX の声で話しかける（今の会話の記録や設定には触らない）。
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import OpusScript from 'opusscript'
import { command } from '../phrases.mjs'
import { createRecorder } from '../rec.mjs'

let bad = 0
const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'OK  ' : 'NG  ', what, more) }
const root = fileURLToPath(new URL('..', import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'stackchan-talk-'))

// 言いつけの文の形
const NAME = /スタックちゃん/g
const kinds = {
  end: ['もういいよ。', 'スタックちゃん、もういいよ', '静かにして', 'もう終わり', 'ストップ', 'またね', '黙って', 'もう大丈夫だよ、ありがとう'],
  game: ['スタックちゃん、ゲームするね', 'これからゲームするから静かにしてて', '友達とゲームやるね'],
  gameEnd: ['ゲーム終わった', 'スタックちゃん、ゲーム終わったよ', '普通に戻っていいよ'],
  save: ['今の残して', 'スタックちゃん、直前の10分を残して', 'さっきの会話を保存しておいて', '今のとっておいて'],
  recStop: ['録音止めて', '録音をやめてください'], recStart: ['録音して', '録音を再開して'], forget: ['今のなし', '今のなしで', 'さっきの消して'],
  none: ['もういいよって言われたんだけど', 'ゲームするなら何がいい？', 'ケーキ残して', '録音ってどうやるの？', '今のなしってどういう意味？', 'ストップウォッチを見て', '今日は何曜日？', 'ゲーム終わったら寝る', '3分たったら教えて'],
}
for (const [kind, list] of Object.entries(kinds)) for (const t of list) { const c = command(t, NAME); check(`文「${t}」`, (c?.kind ?? 'none') === kind, c?.kind ?? 'none') }
check('10分を読む', command('直前の10分を残して', NAME)?.minutes === 10 && command('直前の二十分を残して', NAME)?.minutes === 20)

// 録音の入れ物（時計を進めて 40 分ぶん）
{
  let t = Date.now() - 40 * 60_000, paused = false
  const r = createRecorder({ log() {}, dir: join(dir, 'rec'), file: join(dir, 'rec.json'), now: () => t, paused: () => paused })
  for (let i = 0; i < 40 * 1000; i++) { t += 60; r.push(Buffer.alloc(1920, 1)) }
  r.trim()
  check('30分より前は捨てる', Math.abs(r.seconds() - 1800) <= 1, `${r.seconds()} 秒`)
  check('1分だけ残せる', Math.abs((await r.save(1)).sec - 60) <= 1)
  paused = true; r.push(Buffer.alloc(1920)); check('寝ている間は録らない', Math.abs(r.seconds() - 1800) <= 1); paused = false
  r.forget(); check('今のなしで10分消える', Math.abs(r.seconds() - 1200) <= 1 && !readdirSync(join(dir, 'rec')).length, `${r.seconds()} 秒`)
  r.set(false); check('止めると空になり、覚えない', r.seconds() === 0 && !r.active() && !createRecorder({ log() {}, file: join(dir, 'rec.json') }).on())
}

// 本体のふり
const app = join(dir, 'app'); mkdirSync(join(app, 'data/transcripts'), { recursive: true })
for (const f of readdirSync(root)) if (/\.(mjs|json|py)$/.test(f)) copyFileSync(join(root, f), join(app, f))
symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'), 'junction')
const day = n => new Date(Date.now() - n * 86400_000).toLocaleString('sv').slice(0, 10)
writeFileSync(join(app, 'server.mjs'), readFileSync(join(app, 'server.mjs'), 'utf8').replace(/PURGE_FROM = '[^']*'/, "PURGE_FROM = '2000-01-01'").replace("mdns.bind(5353", "false && mdns.bind(5353"))
for (const n of [6, 9]) writeFileSync(join(app, `data/transcripts/${day(n)}.md`), '- 10:00:00 本人: のこる\n- 10:00:01 （聞き流し） きえる\n')
const port = 8013, server = spawn('node', ['server.mjs'], { cwd: app, env: { ...process.env, STACKCHAN_PORT: String(port) }, windowsHide: true, stdio: 'ignore' })
const health = async () => (await fetch(`http://127.0.0.1:${port}/health`)).json()
for (let i = 0; i < 40; i++) { try { await health(); break } catch { await delay(250) } }
check('7日より前の聞き流しだけ消える', !readFileSync(join(app, `data/transcripts/${day(9)}.md`), 'utf8').includes('きえる') && readFileSync(join(app, `data/transcripts/${day(9)}.md`), 'utf8').includes('のこる') && readFileSync(join(app, `data/transcripts/${day(6)}.md`), 'utf8').includes('きえる'))

const enc = new OpusScript(16000, 1, OpusScript.Application.VOIP)
let said = [], led, speaking = false, talk = []
const ws = new WebSocket(`ws://127.0.0.1:${port}/xiaozhi/v1/`, { headers: { Authorization: `Bearer ${readFileSync(join(app, 'data/token.txt'), 'utf8').trim()}`, 'Device-Id': 'test' } })
ws.on('message', (d, bin) => {
  if (bin) return
  const m = JSON.parse(d)
  if (m.type === 'mcp') {
    const p = m.payload
    if (p.params?.name === 'self.robot.set_led_color') led = p.params.arguments.red
    const result = p.method === 'tools/list' ? { tools: [{ name: 'self.robot.set_led_color' }] } : { content: [{ type: 'text', text: '{}' }] }
    ws.send(JSON.stringify({ type: 'mcp', payload: { jsonrpc: '2.0', id: p.id, result } }))
  }
  if (m.type === 'tts' && m.state === 'start') speaking = true
  if (m.type === 'tts' && m.state === 'stop') speaking = false
  if (m.type === 'tts' && m.state === 'sentence_start') said.push(m.text)
})
await new Promise(ok => ws.on('open', ok))
ws.send(JSON.stringify({ type: 'hello', version: 1, features: { mcp: true }, audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 } }))
await delay(500)
ws.send(JSON.stringify({ type: 'listen', state: 'start', mode: 'auto' }))
// マイクは止めずに、話していない間は小さな物音を送る
const mic = setInterval(() => {
  if (speaking) return
  const b = talk.shift() ?? Buffer.from(Int16Array.from({ length: 960 }, () => (Math.random() - 0.5) * 60).buffer)
  ws.send(Buffer.from(enc.encode(b, 960)))
}, 60)
async function voice(text, speaker) {
  const post = (p, body) => fetch('http://127.0.0.1:50021' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  const q = await (await post(`/audio_query?speaker=${speaker}&text=${encodeURIComponent(text)}`)).json()
  const wav = Buffer.from(await (await post(`/synthesis?speaker=${speaker}`, JSON.stringify({ ...q, outputSamplingRate: 16000, outputStereo: false }))).arrayBuffer())
  const pcm = wav.subarray(wav.indexOf('data') + 8), out = []
  for (let o = 0; o + 1920 <= pcm.length; o += 1920) out.push(Buffer.from(pcm.subarray(o, o + 1920)))
  return out
}
// 話して、返事が終わるまで（返事がなければ quiet 秒）待つ
async function tell(text, { speaker = 13, quiet = 9 } = {}) {
  said = []
  const v = await voice(text, speaker)
  talk.push(...v)
  while (talk.length) await delay(50)
  const end = Date.now() + quiet * 1000
  while (Date.now() < end && !said.length) await delay(50)
  for (let still = 0; said.length && still < 12;) { await delay(100); const h = await health(); still = speaking || h.thinking || h.speaking ? 0 : still + 1 }
  console.log(`     「${text}」→ ${said.join('') || '（黙っている）'}`)
  return said.join('')
}
try {
  await delay(3500)
  check('つないだ直後は名前なしで答えない', !await tell('明日の天気はどうかな。'))
  check('名前を呼ぶと答える', !!await tell('スタックちゃん、今日は何曜日？', { quiet: 25 }))
  check('返事のあとは名前なしで話せる', !!await tell('じゃあ明日は何曜日？', { quiet: 25 }))
  check('もういいよ で終わる', /またね/.test(await tell('もういいよ。')))
  check('終わったあとは答えない', !(await health()).open && !await tell('明後日は何曜日？'))
  check('名前だけで返事', /はーい/.test(await tell('スタックちゃん')))
  await delay(15_500)
  check('15秒で閉じる', !(await health()).open && !await tell('今日は何月何日？'))
  check('録音中のランプ', led === ((await health()).recording ? 60 : 0), `赤 ${led}`)
  check('ゲーム中にする', /名前を呼ばれたとき/.test(await tell('スタックちゃん、ゲームするね。')))
  check('ゲーム中は名前なしに答えない', !await tell('そっちに敵がいるよ、気をつけて。', { speaker: 2 }))
  check('ゲーム中でも呼べば答える', !!await tell('スタックちゃん、いち足すいちは？', { quiet: 25 }))
  check('ゲーム中は続けて答えない', !(await health()).open && !await tell('今の誰がやったの？', { speaker: 2 }))
  check('ゲーム中をやめる', !!await tell('スタックちゃん、ゲーム終わったよ。') && !(await health()).game)
  const h = await health()
  if (h.recording) {
    check('今の残して', /残したよ/.test(await tell('スタックちゃん、今の残して。')))
    const files = readdirSync(join(app, 'data/recordings'))
    check('ファイルができる', files.length === 1, files.join())
    if (process.argv[2]) copyFileSync(join(app, 'data/recordings', files[0]), process.argv[2])
    check('今のなし で消える', /消したよ/.test(await tell('今のなし。')) && !readdirSync(join(app, 'data/recordings')).length)
    check('録音止めて', /止めて/.test(await tell('スタックちゃん、録音止めて。')))
    await delay(1500)
    check('止めるとランプが消え、覚えていない', led === 0 && (await health()).recorded_s === 0)
  } else console.log('     今は寝ている・出かけている扱いなので、録音の通しは飛ばした')
  check('ログに聞き流した中身がない', !/天気|敵がいる/.test(readFileSync(join(app, 'data/stackchan.log'), 'utf8')))
} finally {
  clearInterval(mic); ws.close(); server.kill(); await delay(1500)
  if (bad) console.log(readFileSync(join(app, 'data/stackchan.log'), 'utf8').split('\n').filter(l => !/しきい値|物音/.test(l)).slice(-60).join('\n'))
  rmSync(join(app, 'node_modules'), { force: true }); rmSync(dir, { recursive: true, force: true })
}
console.log(bad ? `NG ${bad} 件` : '全部 OK')
process.exit(bad ? 1 : 0)
