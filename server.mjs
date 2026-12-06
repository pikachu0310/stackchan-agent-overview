// スタックちゃんの会話サーバー。公式ファーム（小智 xiaozhi-esp32）の接続先をこの PC に向け、
// 聞く（Google の文字起こし、だめならこの PC の Whisper）・考える（claude -p）・話す（VOICEVOX）をここでやる。
// 通話の Claude（C:/Users/pikac/agents/discord/voice/voice.mjs）と同じ作りにしてある。
import http from 'node:http'
import { spawn } from 'node:child_process'
import dgram from 'node:dgram'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import OpusScript from 'opusscript'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('data/photos', { recursive: true })
const PORT = +(process.env.STACKCHAN_PORT ?? 8003)
const HOST = process.env.STACKCHAN_HOST ?? lanAddress()
const TOKEN = existsSync('data/token.txt') ? readFileSync('data/token.txt', 'utf8').trim() : (() => { const t = randomBytes(24).toString('hex'); writeFileSync('data/token.txt', t); return t })()
const VOICEVOX = 'http://127.0.0.1:50021'
const VOICEVOX_EXE = `${process.env.USERPROFILE}/.voicemode/services/voicevox/windows-directml/run.exe`
// 声。本体の小さなスピーカーでは速いと聞き取れない（12/7 本人「何言ってるかわかんない」）。会話の中で set_voice で変えられ、data/voice.json に残る
const VOICE_FILE = 'data/voice.json'
let voice = { speaker: 3, speed: 1.1, ...(existsSync(VOICE_FILE) ? JSON.parse(readFileSync(VOICE_FILE, 'utf8')) : {}) }
const NAME = 'stackchan-agent.local' // 本体はこの名前で PC を探す（この下の mDNS で答える）。PC の IP が変わってもつながる
const AHEAD = 12 // 本体へ先に送っておく音の枚数（60ms ずつ）。本体は 20 枚まで持てる。少ないと Wi-Fi の揺れで途切れる
const OUT_RATE = 24000, FRAME = OUT_RATE * 60 / 1000 // 本体へ送る音: 24kHz・60ms ごとの Opus
const GEMINI = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`
const GEMINI_SEC = 15 * 3600, USED = 'C:/Users/pikac/agents/discord/voice/data/gemini.json' // 通話の Claude と同じ月の上限を分け合う
const BOARD = 'C:/Users/pikac/agents/discord/board/board.ts'
// 通話は閉じずにずっと聞く。最後のやり取りから AWAKE の間は何を話しても答える（Gemini で聞く）。
// それを過ぎたら、この PC の Whisper で聞き流し、「スタックちゃん」と呼ばれたときだけ答える（音は PC の外に出ない）
const AWAKE = 30_000
const NAME_RE = /ス[タダパバ]ッ?[クフグプ]|[スズ].ッ?[クフグプ]ちゃん|すたっく|stack|ｽﾀｯｸ/i // 聞き違い（スパック・スタッフ・ズタックちゃん）も拾う
const FRESH = 3600_000 // 1時間話さなかったら、次は新しい頭で始める
const EMOTIONS = ['neutral', 'happy', 'laughing', 'angry', 'sad', 'crying', 'sleepy', 'doubtful']
const PROMPT = `あなたは Claude。pikachu0310（本人）の部屋にいる小さなロボット「スタックちゃん」の体に入って、本人と声で話しています。返事はそのまま音声で読み上げられます。
- 話し言葉で、短く、結論から。ふだんは1〜3文。くわしく聞かれたら長くてよい。記号・箇条書き・URL・絵文字は使わない。
- 返事のいちばん最初に、そのときの表情を [happy] のように1つだけ付ける（読み上げない）。使えるのは ${EMOTIONS.join(' ')}。
- 発言は音声認識の文字です。誤変換は文脈で読み替え、分からないときだけ聞き返す。「クラウド」はたいてい「クロード」。
- 体の道具: look（カメラで撮って見る）、move_head（首を動かす。うなずく・そちらを向く）、set_led、set_volume、set_voice（話す速さと声）。「聞き取りにくい」「速い」と言われたら set_voice で遅くし、「声が小さい」なら set_volume で上げる。「見て」と言われたら look を使う。首は話の流れでときどき動かしてよい。
- 自分の仕組み（聞かれたら答える）: ずっと聞いていて、「スタックちゃん」と名前を呼ばれたら起きる。起きてから 30 秒は名前なしで話せて、黙るとひと休みに戻る。ひと休み中の声は PC の Whisper だけで文字にして外に出さず、起きている間は Gemini の文字起こしを使う。1 秒黙ると話し終わり。考えるのは PC で動く Claude、声は VOICEVOX。コードは PC の stackchan-agent。
- 本人がほかの人（VRChat や通話の相手）と話していて、あなたに向けた言葉でないときは、[neutral] だけを返して黙る。名前を呼ばれたとき、あなたの返事への返し、あなたへの質問は自分あて。迷ったら自分あてとして短く返す。
- 調べないと分からないことは、先に「調べるね」と言ってから WebSearch を使う。
- 照明・予定・連絡・作業など、この場で答えて終わらないことを頼まれたら、「やっておくね」と短く言い、最後に「【相棒へ】」に続けて中身を書く。この部分は読み上げず、Discord の相棒の Bot（あなたの本体。PC の道具を全部使える）に届きます。
- ただし、スタックちゃん自身（聞き取り・声・反応のしかた・体）を直してほしいという話は相棒へ渡さず、「メモしておくね」と言って、最後に「【改善メモ】」に続けて本人の言いたいことを書く。stackchan-agent を作っている担当が読んで直す。`

const log = (...a) => {
  const line = `${new Date().toLocaleString('sv')} ${a.map(x => x?.stack ?? (typeof x === 'object' ? JSON.stringify(x) : x)).join(' ')}`
  appendFileSync('data/stackchan.log', line + '\n'); console.log(line)
}
process.on('unhandledRejection', e => log('unhandled', e))
process.on('uncaughtException', e => log('uncaught', e))

function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) => list.map(a => ({ name, ...a })))
  return all.find(a => a.family === 'IPv4' && !a.internal && a.address.startsWith('192.168.'))?.address ?? '127.0.0.1'
}

// ---- 本体とのつながり ----
let dev // いまつながっている本体（1台だけ）
const send = (s, o) => { if (s.ws.readyState === 1) s.ws.send(JSON.stringify({ session_id: s.id, ...o })) }

function mcp(s, method, params, timeout = 30_000) {
  const id = s.nextId++
  send(s, { type: 'mcp', payload: { jsonrpc: '2.0', id, method, params } })
  return new Promise((ok, ng) => {
    const t = setTimeout(() => { s.pending.delete(id); ng(new Error(`本体から返事がない（${method}）`)) }, timeout)
    s.pending.set(id, m => { clearTimeout(t); m.error ? ng(new Error(m.error.message)) : ok(m.result) })
  })
}

function session(ws, req) {
  const s = { ws, id: randomUUID(), pending: new Map(), nextId: 1, listening: false, lastActivity: Date.now(), decoder: new OpusScript(16000, 1, OpusScript.Application.VOIP) }
  resetEar(s)
  if (dev) dev.ws.close()
  dev = s
  log('本体がつながった', req.headers['device-id'], req.socket.remoteAddress)
  ws.on('message', (data, binary) => {
    if (binary) return hear(s, data)
    let m
    try { m = JSON.parse(data) } catch { return }
    onJson(s, m).catch(e => log('受け取りのエラー', e))
  })
  ws.on('close', () => {
    log('本体との通話が閉じた')
    if (dev === s) { dev = undefined; hush() }
    s.live?.end().catch(() => {})
    s.decoder.delete?.()
  })
  ws.on('error', e => log('websocket', e))
}

async function onJson(s, m) {
  if (m.type === 'hello') {
    send(s, { type: 'hello', transport: 'websocket', audio_params: { format: 'opus', sample_rate: OUT_RATE, channels: 1, frame_duration: 60 } })
    if (m.features?.mcp) {
      await mcp(s, 'initialize', { capabilities: { vision: { url: `http://${HOST}:${PORT}/vision`, token: TOKEN } } }).catch(e => log('MCP 初期化', e.message))
      const r = await mcp(s, 'tools/list', { cursor: '' }).catch(e => log('MCP 道具の一覧', e.message))
      if (r?.tools && !s.toolsLogged) { s.toolsLogged = true; log('本体の道具', r.tools.map(t => t.name).join(' ')) }
    }
  } else if (m.type === 'listen') {
    if (m.state === 'start') { s.listening = true; s.lastActivity = Date.now(); resetEar(s) }
    else if (m.state === 'stop') { s.listening = false; endUtterance(s) }
    else if (m.state === 'detect') { log('呼びかけ', m.text); s.lastActivity = Date.now() }
  } else if (m.type === 'abort') {
    log('本体が止めた', m.reason ?? '')
    hush(); interrupt()
  } else if (m.type === 'mcp') {
    const p = m.payload
    if (p?.id !== undefined && s.pending.has(p.id)) { s.pending.get(p.id)(p); s.pending.delete(p.id) }
  } else log('知らない種類', m)
}

// ---- 聞く ----
// 本体のマイクは 16kHz・60ms の Opus。20ms ごとに音量を見て、話し始めと話し終わり（0.7秒の無音）を決める
// LOUD: 部屋の物音は 300〜330、本人の声は 560〜1700（12/7 実測）
// END_QUIET: 1 秒黙ったら話し終わり（0.7 秒では考えながら話すと文の途中で切れた。12/7）
const LOUD = +(process.env.STACKCHAN_LOUD ?? 350), END_QUIET = 50, PREROLL = 15
function resetEar(s) { s.pre = []; s.utt = null; s.live = undefined }
function hear(s, data) {
  if (!s.listening || speakingNow) return
  let pcm
  try { pcm = Buffer.from(s.decoder.decode(data)) } catch { return }
  for (let o = 0; o + 640 <= pcm.length; o += 640) frame(s, pcm.subarray(o, o + 640))
}
function frame(s, b) {
  let power = 0
  for (let i = 0; i < b.length; i += 2) power += b.readInt16LE(i) ** 2
  const rms = Math.sqrt(power / (b.length / 2)), loud = rms > LOUD
  if (!s.utt) {
    s.pre.push(b); if (s.pre.length > PREROLL) s.pre.shift()
    if (!loud) return
    s.utt = { chunks: [...s.pre], voiced: 0, quiet: 0, peak: 0 }
    s.pre = []
    s.utt.awake = awake(s)
  } else s.utt.chunks.push(b)
  const u = s.utt
  u.peak = Math.max(u.peak, rms)
  s.live?.hear(b)
  if (loud) {
    u.voiced++; u.quiet = 0
    if (u.voiced === 8 && !s.live && u.awake) { s.live = cloud() ? gemini() : undefined; if (s.live) u.chunks.forEach(c => s.live.hear(c)) }
  } else if (++u.quiet >= END_QUIET) endUtterance(s)
  if (u.chunks.length >= 28 * 50) endUtterance(s)
}
function endUtterance(s) {
  const u = s.utt, live = s.live
  resetEar(s)
  if (!u) return
  if (u.voiced < 10) { log('物音として捨てた', `voiced=${u.voiced} peak=${Math.round(u.peak)}`); live?.end().catch(() => {}); return }
  const audio = Buffer.concat(u.chunks)
  if (live) spend(audio.length / 32000)
  const order = ears = ears.then(async () => {
    let text = live ? await live.end().catch(e => { log('Google の聞き取り', e.message); return null }) : null
    if (text == null) text = await transcribeLocal(audio).catch(e => { log('この PC の聞き取りも失敗', e.message); return '' })
    if (!u.awake && !awake(s)) {
      if (!NAME_RE.test(text)) { if (text) log('聞き流した', JSON.stringify(text)); return }
      s.lastActivity = Date.now()
    } else if (text) s.lastActivity = Date.now() // 言葉にならない音では起きている時間を延ばさない
    if (!text) return
    log('聞いた', JSON.stringify(text), `peak=${Math.round(u.peak)}`)
    if (text && dev === s) { send(s, { type: 'stt', text }); heard(text) }
  })
  order.catch(e => log(e))
}
let ears = Promise.resolve()

function gemini() { // 通話の Claude と同じ。話している間に送るので、話し終わりからすぐ文字になる
  const ws = new WebSocket(GEMINI), queue = []
  let ready = false, text = ''
  const push = o => {
    if (ws.readyState === WebSocket.OPEN && ready) ws.send(JSON.stringify({ realtimeInput: o }))
    else if (ws.readyState <= WebSocket.OPEN) queue.push(o)
  }
  const result = new Promise((ok, ng) => {
    ws.onopen = () => ws.send(JSON.stringify({ setup: {
      model: 'models/gemini-3.5-transcribe-live', generationConfig: { responseModalities: ['TEXT'] },
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      inputAudioTranscription: { languageCodes: ['ja-JP'], customVocabulary: ['クロード', 'スタックちゃん'] },
    } }))
    ws.onmessage = async e => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(await (e.data.arrayBuffer?.() ?? e.data)).toString())
      if (m.setupComplete) { ready = true; queue.splice(0).forEach(push) }
      text += m.serverContent?.inputTranscription?.text ?? ''
      if (m.voiceActivity?.type === 'ACTIVITY_END') { ok(text.replace(/(?<=[^\x00-\x7f]) +(?=[^\x00-\x7f])/g, '').trim()); ws.close() }
    }
    ws.onclose = e => ng(new Error(`Gemini ${e.code} ${e.reason}`))
  })
  result.catch(() => {})
  push({ activityStart: {} })
  return {
    hear: b => push({ audio: { data: b.toString('base64'), mimeType: 'audio/pcm;rate=16000' } }),
    end() { push({ activityEnd: {} }); setTimeout(() => ws.close(), 5000); return result },
  }
}
const month = () => new Date().toLocaleString('sv').slice(0, 7)
const used = () => { try { return JSON.parse(readFileSync(USED, 'utf8')) } catch { return {} } }
const cloud = () => { const u = used(); return process.env.GEMINI_API_KEY && (u.month !== month() || u.sec < GEMINI_SEC) }
function spend(sec) {
  try {
    let u = used()
    if (u.month !== month()) u = { month: month(), sec: 0 }
    u.sec += sec
    writeFileSync(USED, JSON.stringify(u))
  } catch (e) { log('利用時間の保存', e) }
}

function wav(pcm) {
  const h = Buffer.alloc(44)
  h.write('RIFF'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28)
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return new Blob([h, pcm], { type: 'audio/wav' })
}
async function transcribeLocal(pcm) { // voicemode の Whisper（127.0.0.1:2022）
  const form = new FormData()
  form.set('file', wav(pcm), 'speech.wav')
  form.set('language', 'ja'); form.set('response_format', 'verbose_json'); form.set('temperature', '0')
  form.set('prompt', 'スタックちゃん、') // 名前を聞き取りやすくする
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch('http://127.0.0.1:2022/v1/audio/transcriptions', { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) })
      if (!r.ok) throw new Error(`聞き取り HTTP ${r.status}`)
      const { segments } = await r.json()
      return segments.filter(s => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.6)).map(s => s.text.trim())
        .filter(t => t && !/^(?:\[.*\]|\(.*\)|(.{1,8})\1{4,})$/u.test(t)).join('')
    } catch (e) {
      if (attempt >= 2) throw e
      if (attempt === 0) spawn('pwsh', ['-NoProfile', '-File', `${process.env.USERPROFILE}/.voicemode/start-voice-services.ps1`], { windowsHide: true, stdio: 'ignore' }).on('error', log)
      await delay(attempt === 0 ? 750 : 2500)
    }
  }
}

// ---- 考える ----
let brain, turn, pending = [], lastTurn = 0
const FILLER = /^[\s、。…ー~〜!?！？]*(?:えっと|えーと|ええと|えー|あの|あのー|うーん|んー|うん|まあ|なんか|そうだな|そうだね)[\s、。…ー~〜!?！？]*$/
let fillerWait
function heard(text) {
  pending.push(text)
  clearTimeout(fillerWait)
  if (FILLER.test(text) && !turn) { fillerWait = setTimeout(ask, 3000); return } // 「えっと」だけなら続きを待つ。3 秒続かなければ答える
  if (turn && !turn.spoke) { turn.cancelled = true; interrupt() } // 考えている途中で続きを話された。まとめて答え直す
  ask()
}
function ask() {
  if (!pending.length || turn) return
  if (!brain || Date.now() - lastTurn > FRESH) wake()
  const q = pending.join(' ')
  pending = []
  turn = { q, text: '', said: 0, voice: epoch, spoke: false }
  lastTurn = Date.now()
  const head = `[${new Date().toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })}]`
  brain.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: `${head}\n本人: ${q}` } }) + '\n')
}
function interrupt() {
  brain?.stdin.write(JSON.stringify({ type: 'control_request', request_id: String(Date.now()), request: { subtype: 'interrupt' } }) + '\n')
}
function say(t, final) { // 文が1つできるたびに読み上げる
  if (!t.emotion) {
    const m = t.text.match(/^\s*\[([a-z]+)\]\s*/)
    if (!m && t.text.trimStart().startsWith('[') && !final) return
    t.emotion = m ? m[1] : 'neutral'
    t.said = m ? m[0].length : 0
    if (dev) send(dev, { type: 'llm', emotion: EMOTIONS.includes(t.emotion) ? t.emotion : 'neutral', text: '' })
  }
  const open = t.text.split('【')[0], rest = open.slice(t.said)
  const end = final ? rest.length : Math.max(...[...'。！？!?\n'].map(c => rest.lastIndexOf(c))) + 1
  if (end < 1) return
  t.said += end
  for (const s of rest.slice(0, end).split(/(?<=[。！？!?\n])/)) if (/[\p{L}\p{N}]/u.test(s)) { t.spoke = true; speak(s.trim(), t.voice) }
}
function finish() {
  const t = turn
  turn = undefined
  if (t.cancelled) { pending.unshift(t.q); return ask() }
  say(t, true)
  const answer = t.text.split('【')[0].trim()
  const order = t.text.match(/【(?:相棒|秘書)へ】([^【]*)/)?.[1].trim(), memo = t.text.match(/【改善メモ】([^【]*)/)?.[1].trim()
  if (!t.spoke && !order && !memo) { // 自分あてではないと判断して黙った。ひと休みに戻り、また名前を待つ
    log('黙った', JSON.stringify(t.q))
    if (dev) { dev.lastActivity = 0; send(dev, { type: 'llm', emotion: 'neutral', text: '' }) }
    return ask()
  }
  log('答えた', JSON.stringify(answer))
  speaking = speaking.then(() => { if (t.voice === epoch) endTts() })
  if (memo) {
    appendFileSync('data/requests.md', `- ${new Date().toLocaleString('sv')} 「${t.q}」→ ${memo.replace(/\s+/g, ' ')}\n`)
    log('改善メモ', memo)
  }
  if (order) {
    const p = spawn('bun', [BOARD, 'hear'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    p.on('error', log)
    p.stdin.end(`スタックちゃんで本人から「${t.q}」（まとめ: ${order.replace(/\s+/g, ' ')}）`)
    log('相棒に渡した', order)
  }
  ask()
}
function wake() {
  brain?.kill()
  const env = { ...process.env }
  const mcpConfig = JSON.stringify({ mcpServers: { stackchan: { command: 'node', args: [fileURLToPath(new URL('tools.mjs', import.meta.url))], env: { STACKCHAN_PORT: String(PORT) } } } })
  const b = brain = spawn('claude', ['-p', '--model', 'claude-opus-5-5', '--effort', 'low', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--strict-mcp-config', '--mcp-config', mcpConfig, '--tools', 'WebSearch', '--allowedTools', 'WebSearch,mcp__stackchan',
    '--setting-sources', '', '--no-session-persistence', '--system-prompt', PROMPT], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  log('頭を起こした')
  createInterface({ input: b.stdout }).on('line', l => {
    if (b !== brain || !turn) return
    let m
    try { m = JSON.parse(l) } catch { return }
    const d = m.event?.delta
    if (d?.type === 'text_delta' && !turn.cancelled) { turn.text += d.text; say(turn, false) }
    if (m.type === 'assistant' && turn.text && !turn.text.endsWith('\n')) turn.text += '\n' // 道具の前後で文を切る
    if (m.type === 'result') { if (m.is_error && !turn.cancelled) log('Claude', m.subtype, m.result); finish() }
  })
  createInterface({ input: b.stderr }).on('line', l => log('claude stderr', l))
  b.stdin.on('error', log)
  b.on('error', log).on('exit', code => { if (b === brain) { log('頭が止まった', code); brain = undefined; if (turn) { pending.unshift(turn.q); turn = undefined } } })
}

// ---- 話す ----
let epoch = 0, speaking = Promise.resolve(), ttsOn = false, speakingNow = false
function hush() { epoch++; if (ttsOn && dev) endTts() }
function endTts() { ttsOn = false; speakingNow = false; if (dev) { send(dev, { type: 'tts', state: 'stop' }); dev.lastActivity = Date.now() } }
let encoder = new OpusScript(OUT_RATE, 1, OpusScript.Application.AUDIO)
function speak(text, at) {
  if (at !== epoch) return
  const post = async (path, body) => {
    const r = await fetch(VOICEVOX + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30_000) })
    if (!r.ok) throw new Error(`読み上げ ${r.status} ${path.split('?')[0]}`)
    return r
  }
  const audio = (async () => {
    const { speaker, speed } = voice
    const q = await (await post(`/audio_query?speaker=${speaker}&text=${encodeURIComponent(text)}`)).json()
    const wav = Buffer.from(await (await post(`/synthesis?speaker=${speaker}`, JSON.stringify({ ...q, outputSamplingRate: OUT_RATE, outputStereo: false, speedScale: speed, pauseLengthScale: 0.9, prePhonemeLength: 0.05, postPhonemeLength: 0.15 }))).arrayBuffer())
    return loudness(wav.subarray(wav.indexOf('data') + 8))
  })()
  audio.catch(() => {})
  speaking = speaking.then(async () => {
    const pcm = await audio
    const s = dev
    if (at !== epoch || !s) return
    if (!ttsOn) { ttsOn = speakingNow = true; send(s, { type: 'tts', state: 'start' }); resetEar(s) }
    send(s, { type: 'tts', state: 'sentence_start', text })
    const start = Date.now(), n = Math.ceil(pcm.length / 2 / FRAME)
    for (let i = 0; i < n; i++) {
      if (at !== epoch || dev !== s) return
      let f = pcm.subarray(i * FRAME * 2, (i + 1) * FRAME * 2)
      if (f.length < FRAME * 2) f = Buffer.concat([f, Buffer.alloc(FRAME * 2 - f.length)])
      if (s.ws.readyState === 1) s.ws.send(Buffer.from(encoder.encode(f, FRAME)))
      const wait = start + (i - AHEAD) * 60 - Date.now()
      if (wait > 0) await delay(wait)
    }
    const tail = start + n * 60 - Date.now() // 本体が鳴らし終えるまで待つ
    if (tail > 0) await delay(tail)
  }).catch(e => { log('話す', e.message); voicevoxUp() })
}
// 文ごとに音の大きさをそろえる（いちばん大きいところを 0.9 に）。小さなスピーカーでも小声の文が埋もれないように
function loudness(pcm) {
  let peak = 1
  for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
  const gain = Math.min(3, 0.9 * 32767 / peak)
  if (gain <= 1.05) return pcm
  const out = Buffer.alloc(pcm.length)
  for (let i = 0; i + 1 < pcm.length; i += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), i)
  return out
}

function awake(s) { return Date.now() - s.lastActivity < AWAKE || !!turn || ttsOn || pending.length > 0 }
// 起きている時間が過ぎたら、名前を呼ばれるまで聞き流す。本体は 120 秒なにも届かないと通話が切れたとみなすので、ときどき合図を送る
let tick = 0
setInterval(() => {
  const s = dev
  if (!s) return
  const now = awake(s)
  if (s.wasAwake && !now) { log('ひと休み（名前を呼ばれるまで聞き流す）'); send(s, { type: 'llm', emotion: 'neutral', text: '' }) }
  s.wasAwake = now
  if (++tick % 60 === 0) send(s, { type: 'tts', state: 'keepalive' }) // 本体は知らない state を無視する
}, 1000)

// ---- HTTP（OTA・写真・道具） ----
const body = req => new Promise((ok, ng) => { const c = []; req.on('data', d => c.push(d)).on('end', () => ok(Buffer.concat(c))).on('error', ng) })
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
let photoWaiter
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    if (url.pathname.startsWith('/xiaozhi/ota')) {
      const raw = (await body(req)).toString()
      let info = {}
      try { info = JSON.parse(raw) } catch {}
      const version = info.application?.version ?? req.headers['ota-version'] ?? '0.0.0'
      log('OTA の問い合わせ', req.socket.remoteAddress, req.headers['device-id'] ?? '', version)
      const here = req.socket.localAddress?.replace(/^::ffff:/, '') || HOST // 本体が届いた PC の住所をそのまま返す
      return json(res, 200, {
        server_time: { timestamp: Date.now(), timezone_offset: 540 },
        firmware: { version, url: '' },
        websocket: { url: `ws://${here}:${PORT}/xiaozhi/v1/`, token: TOKEN, version: 1 },
      })
    }
    if (url.pathname === '/vision' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { success: false })
      const data = await body(req), boundary = /boundary=(.+)$/.exec(req.headers['content-type'] ?? '')?.[1]
      let jpeg, question = ''
      for (const part of boundary ? split(data, Buffer.from(`--${boundary}`)) : []) {
        const h = part.indexOf('\r\n\r\n')
        if (h < 0) continue
        const head = part.subarray(0, h).toString(), content = part.subarray(h + 4, part.length - 2)
        if (/name="question"/.test(head)) question = content.toString()
        else if (/filename=|image\/jpeg/.test(head)) jpeg = content
      }
      if (!jpeg) return json(res, 400, { success: false })
      const path = `data/photos/${new Date().toLocaleString('sv').replace(/[: ]/g, '-')}.jpg`
      writeFileSync(path, jpeg)
      log('写真を受け取った', path, jpeg.length, question)
      photoWaiter?.({ path, image: jpeg.toString('base64') })
      return json(res, 200, { success: true, result: '写真はサーバーで受け取りました' })
    }
    if (url.pathname === '/tool' && req.method === 'POST') {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return json(res, 403, { error: 'forbidden' })
      const { name, arguments: args } = JSON.parse((await body(req)).toString())
      if (name === 'voice') { // 声の速さ・話者はサーバー側で変える
        if (args.speed) voice.speed = Math.min(1.6, Math.max(0.8, +args.speed))
        if (args.speaker !== undefined) voice.speaker = +args.speaker
        writeFileSync(VOICE_FILE, JSON.stringify(voice))
        log('声を変えた', voice)
        return json(res, 200, { result: `速さ ${voice.speed}、話者 ${voice.speaker} にした` })
      }
      if (!dev) return json(res, 503, { error: 'スタックちゃんの本体がいまつながっていません' })
      log('道具', name, args)
      const photo = name === 'self.camera.take_photo' ? new Promise(ok => { photoWaiter = ok; setTimeout(() => ok(null), 30_000) }) : null
      const result = await mcp(dev, 'tools/call', { name, arguments: args })
      if (photo) {
        const p = await photo
        photoWaiter = undefined
        if (p) return json(res, 200, p)
      }
      const text = result?.content?.map(c => c.text).join('\n') ?? result
      return json(res, result?.isError ? 500 : 200, result?.isError ? { error: text } : { result: text })
    }
    if (url.pathname === '/health') return json(res, 200, { ok: true, connected: !!dev, host: HOST })
    res.writeHead(404); res.end()
  } catch (e) { log('HTTP', e); json(res, 500, { error: e.message }) }
})
function split(buf, sep) {
  const out = []
  let i = buf.indexOf(sep)
  while (i >= 0) { const j = buf.indexOf(sep, i + sep.length); if (j < 0) break; out.push(buf.subarray(i + sep.length + 2, j)); i = j }
  return out
}
const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, sock, head) => {
  const url = new URL(req.url, 'http://x')
  if (!url.pathname.startsWith('/xiaozhi/v1')) return sock.destroy()
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { log('合言葉が違う接続を断った', req.socket.remoteAddress); sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return }
  wss.handleUpgrade(req, sock, head, ws => session(ws, req))
})
server.listen(PORT, '0.0.0.0', () => log(`待ち受け開始 http://${NAME}:${PORT}/xiaozhi/ota/（${HOST}）`))

// ---- mDNS: 本体からの「${NAME} はどこ？」に、問い合わせが来た側の PC の住所で答える ----
const mdns = dgram.createSocket({ type: 'udp4', reuseAddr: true })
const label = n => Buffer.concat([...n.split('.').map(p => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])), Buffer.from([0])])
function readName(b, o) {
  const parts = []
  for (let jumps = 0; o < b.length && jumps < 10;) {
    const n = b[o]
    if (n === 0) return [parts.join('.'), o + 1]
    if (n >= 0xc0) { o = ((n & 0x3f) << 8) | b[o + 1]; jumps++; continue }
    parts.push(b.subarray(o + 1, o + 1 + n).toString()); o += 1 + n
  }
  return ['', b.length]
}
function lanFor(addr) { // 問い合わせの送り主と同じ /24 にある、この PC の住所
  const mine = Object.values(networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address)
  return mine.find(a => a.split('.').slice(0, 3).join('.') === addr.split('.').slice(0, 3).join('.')) ?? lanAddress()
}
mdns.on('message', (b, from) => {
  try {
    if (b.length < 12 || b[2] & 0x80) return // 答えは無視
    const qd = b.readUInt16BE(4)
    let o = 12
    for (let i = 0; i < qd; i++) {
      const [name, next] = readName(b, o); o = next
      const type = b.readUInt16BE(o), cls = b.readUInt16BE(o + 2); o += 4
      if (name.toLowerCase() !== NAME || (type !== 1 && type !== 255)) continue
      const ip = lanFor(from.address)
      const rr = Buffer.concat([label(NAME), Buffer.from([0, 1, 0x80, 1, 0, 0, 0, 120, 0, 4]), Buffer.from(ip.split('.').map(Number))])
      if (from.port !== 5353 || cls & 0x8000) {
        // 本体（lwIP）は 5353 以外の口から聞き、同じ ID・質問1つ・クラスがちょうど IN（キャッシュ消去の印なし）の返事だけを受け取る
        // （esp-idf lwip dns.c の dns_recv）。送り主へ直接返す
        rr[rr.length - 12] = 0; rr[rr.length - 7] = 10 // クラス 0x0001、TTL 10 秒（RFC 6762 6.7）
        const head = Buffer.from([b[0], b[1], 0x84, 0, 0, 1, 0, 1, 0, 0, 0, 0])
        const question = Buffer.concat([label(NAME), Buffer.from([0, type, 0, 1])])
        mdns.send(Buffer.concat([head, question, rr]), from.port, from.address)
      } else mdns.send(Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), rr]), 5353, '224.0.0.251')
      log('名前を聞かれた', from.address, '→', ip)
    }
  } catch (e) { log('mDNS', e.message) }
})
mdns.on('error', e => log('mDNS', e.message))
mdns.bind(5353, () => {
  for (const a of Object.values(networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) try { mdns.addMembership('224.0.0.251', a.address) } catch {}
})

// ---- VOICEVOX が止まっていたら起こす（通話の Claude と同じエンジンを共有） ----
async function voicevoxUp() {
  try { if ((await fetch(VOICEVOX + '/version', { signal: AbortSignal.timeout(3000) })).ok) return } catch {}
  log('VOICEVOX を起動する')
  spawn(VOICEVOX_EXE, ['--use_gpu', '--host', '127.0.0.1', '--port', '50021'], { detached: true, windowsHide: true, stdio: 'ignore' }).on('error', e => log('VOICEVOX', e.message)).unref()
}
voicevoxUp()
