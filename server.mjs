// スタックちゃんの会話サーバー。公式ファーム（小智 xiaozhi-esp32）の接続先をこの PC に向け、
// 聞く（Google の文字起こし、だめならこの PC の Whisper）・考える（claude -p）・話す（VOICEVOX）をここでやる。
// 通話の Claude（C:/Users/pikac/agents/discord/voice/voice.mjs）と同じ作りにしてある。
import http from 'node:http'
import { spawn } from 'node:child_process'
import dgram from 'node:dgram'
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import OpusScript from 'opusscript'
import { createSleep } from './sleep.mjs'
import { createLights } from './lights.mjs'
import { sleepPage } from './sleep-page.mjs'
import { createMetrics, TEST_TEXT } from './speech-metrics.mjs'
import { command } from './phrases.mjs'
import { createRecorder } from './rec.mjs'

// wake-bench は専用の作業ディレクトリで fork する。通常の接続からは選べない。
const wakeBench = process.argv.includes('--wake-bench')
const wakeBaseline = wakeBench && process.argv.includes('--baseline')
if (wakeBench) {
  if (!process.send || process.env.STACKCHAN_PORT !== '0' || existsSync('data')) throw Error('wake-bench は空の一時領域で起動してください')
  process.on('disconnect', () => process.exit())
} else process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('data/photos', { recursive: true }); mkdirSync('data/transcripts', { recursive: true })
const PORT = +(process.env.STACKCHAN_PORT ?? 8003)
const HOST = process.env.STACKCHAN_HOST ?? lanAddress()
const TOKEN = existsSync('data/token.txt') ? readFileSync('data/token.txt', 'utf8').trim() : (() => { const t = randomBytes(24).toString('hex'); writeFileSync('data/token.txt', t); return t })()
const VOICEVOX = 'http://127.0.0.1:50021'
const VOICEVOX_EXE = `${process.env.USERPROFILE}/.voicemode/services/voicevox/windows-directml/run.exe`
// 声。本体の小さなスピーカーでは速いと聞き取れない（12/7 本人「何言ってるかわかんない」）。会話の中で set_voice で変えられ、data/voice.json に残る
const VOICE_FILE = 'data/voice.json'
let voice = { speaker: 3, speed: 1.1, ...(existsSync(VOICE_FILE) ? JSON.parse(readFileSync(VOICE_FILE, 'utf8')) : {}) }
const NAME = 'stackchan-agent.local' // 本体はこの名前で PC を探す（この下の mDNS で答える）。PC の IP が変わってもつながる
const AHEAD = /^(?:[0-9]|1[0-9]|20)$/.test(process.env.TTS_AHEAD) ? Number(process.env.TTS_AHEAD) : 12
const FRAME_MS = [20, 40, 60].includes(Number(process.env.TTS_FRAME_MS)) ? Number(process.env.TTS_FRAME_MS) : 60
const OUT_RATE = 24000, FRAME = OUT_RATE * FRAME_MS / 1000 // マイクの設定は変えない
const GEMINI = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`
const GEMINI_SEC = 15 * 3600, USED = 'C:/Users/pikac/agents/discord/voice/data/gemini.json' // 通話の Claude と同じ月の上限を分け合う
// 通話は閉じずにずっと聞く。スタックちゃんが声を出し終えてから AWAKE の間だけ、名前なしで話せる（Gemini で聞く）。
// 聞こえた言葉では延ばさない（前は誰の声でも延び、友達と遊んでいる間ずっと終わらなかった。12/15 本人「1A」）。
// それを過ぎたら、この PC の Whisper で聞き流し、「スタックちゃん」と呼ばれたときだけ答える（音は PC の外に出ない）
const AWAKE = 15_000
const ALIKE = '(?:[スズサさ][タダツつ]?ッ?|パッ)[クカかく](?:ちゃん|チャン|じゃん|ジャン)' // 部屋がうるさいときの聞き違い（サクちゃん・サッカちゃん・さつかちゃん・スタッカちゃん・パックジャン。12/7 夕方）
// 12/7 の Whisper。「さっくちゃん」「あさっかちゃん」は呼びかけだけのときに限る。
const SHORT_CALL = String.raw`^[\s、。！？!?]*(?:あ?さっ[くか]|たっく)ちゃん[\s、。！？!?ー〜~]*$`
// 実家での聞き違い。「アタックちゃん」など単語の一部は拾わない。
const CLIPPED_NAME = String.raw`(?<![ァ-ヿー])(?:キ)?タック(?:ちゃん|チャン)(?!ねる|ネル)`
// 「スタッフさん」でも起きていた。「フ」は「ちゃん」が続く場合だけ許す。
const NAME_END = wakeBaseline ? '(?:[クグプ]|フ(?!ォン))' : '[クグプ]'
const NAME_RE = new RegExp(`(?:ス[タダパバ]ッ?${NAME_END}|すたっく|stack|ｽﾀｯｸ)(?:ちゃん|チャン)?|[スズ].ッ?[クフグプ](?:ちゃん|チャン)|${ALIKE}|${SHORT_CALL}|${CLIPPED_NAME}`, 'i')
const NAME_RE_ALL = new RegExp(NAME_RE.source, 'gi')
const BRAIN_MAX = 80_000 // 頭の文脈がこのトークン数を超えたら、記録を読ませた新しい頭に替える（忘れはしない。12/7 本人「それまでの会話を忘れるのは…消さないでほしい」）
const EMOTIONS = ['neutral', 'happy', 'laughing', 'angry', 'sad', 'crying', 'sleepy', 'doubtful']
const PROMPT = `あなたは Claude。pikachu0310（本人）の部屋にいる小さなロボット「スタックちゃん」の体に入って、本人と声で話しています。返事はそのまま音声で読み上げられます。
- 話し言葉で、短く、結論から。ふだんは1〜3文。くわしく聞かれたら長くてよい。記号・箇条書き・URL・絵文字は使わない。
- 返事のいちばん最初に、そのときの表情を [happy] のように1つだけ付ける（読み上げない）。使えるのは ${EMOTIONS.join(' ')}。
- 発言は音声認識の文字です。誤変換は文脈で読み替え、分からないときだけ聞き返す。「クラウド」はたいてい「クロード」。
- 体の道具: look（カメラで撮って見る）、move_head（首を動かす。うなずく・そちらを向く）、set_led、set_volume、set_voice（話す速さと声）、recall（前の会話の記録を探す）、set_alarm（決めた時刻に声をかける）、sleep（寝た・起きたの記録と、寝た時刻から起こす目覚まし）。「聞き取りにくい」「速い」と言われたら set_voice で遅くし、「声が小さい」なら set_volume で上げる。「見て」と言われたら look を使う。首は話の流れでときどき動かしてよい。
- 夜（23時〜6時）や本人が眠そうなときは、とくに短く、やさしく。「何分後に教えて」は set_alarm で入れる。
- 寝る・起きる: PC が本人の居場所（PC・VR・部屋・出かけている・寝ている）を見ていて、寝たら「寝てから7.5時間・昼12時（寝てから4.5時間はおく）・朝の予定の1時間前（オンラインは30分前）」のうちいちばん早い時刻に起こす。昼に寝ても普通の眠りとして数える。PC からも顔からも声からも30分離れて明かりがついていると、あなたが小さな声で「寝ちゃったのだ？」と聞くことがある。そのあとの「起きてるよ」などには短く返す（返事がなければ寝落ちとみなして、部屋の明かりがつながっていれば消す）。起こし始めたら、本人が PC をさわるか、あなたの前で顔を見せる（ベッドから出た）まで止まらない。「おやすみ」「もう寝る」と言われたら sleep に bed: true を入れて短くおやすみを返す。「明日は8時に起こして」「何時までに起こして」は sleep の wake_by（その夜だけ、ほかの条件より早ければそれを使う）。「何時間寝た？」「何時に起こす？」は sleep で調べて答える。起こしている間に「あと5分」「止めて」と言われても止められない。やさしく、でもベッドから出てあなたの前に来るよう促す。
- 記憶: 本人と話した言葉と返事は PC の data/transcripts に日ごとに残っている（ひと休み中に聞こえた言葉は 7 日で消す）。頭が新しくなっても、最初に最近の記録を読ませる。それより前のことや「前に何て言ってた？」は recall で探してから答える。
- 本人の顔の向きは PC がカメラで見て、名前を呼ばれたときと話している間に自動で向く。自分で move_head を使うのは、うなずく・首をかしげる・指された方を見るとき。
- 自分の仕組み（聞かれたら答える）: ずっと聞いていて、「スタックちゃん」と名前を呼ばれたら起きる。名前だけなら「はーい」と返し、続けて話すと前に短い音を鳴らす。返事のあと 15 秒は名前なしで話せて、過ぎるとひと休みに戻る（周りの声では延びない）。「もういいよ」「静かにして」ですぐ終わる。「ゲームするね」と言われたら「ゲーム終わった」まで、名前を呼ばれたときに 1 回だけ答える。ひと休み中の声は PC の Whisper だけで文字にして外に出さず、起きている間は Gemini の文字起こしを使う。1 秒黙ると話し終わり。考えるのは PC で動く Claude、声は VOICEVOX。コードは PC の stackchan-agent。
- 録音: 直前の 30 分の音だけを PC のメモリーに覚えていて、「今の残して」と言われたら data/recordings に残す。「録音止めて」「録音して」で止める・始める。「今のなし」で直前の 10 分を消す。録音中は体のランプが赤い。寝ている・出かけていると分かっている間は録らない。音は PC の外に出ない。決まった言い方はあなたに届く前に済むが、違う言い方で頼まれたら recording と talk_mode を使う。
- 本人がほかの人（VRChat や通話の相手）と話していて、あなたに向けた言葉でないときは、[neutral] だけを返して黙る。名前を呼ばれたとき、あなたの返事への返し、あなたへの質問は自分あて。迷ったら自分あてとして短く返す。
- 調べないと分からないことは、先に「調べるね」と言ってから WebSearch を使う。
- 照明・予定・連絡・作業など、この場で答えて終わらないことは、あなたにはできない（本人の頼みごとは Claude アプリで受ける決まり）。「メモしたよ。あとで Claude アプリの受付で頼んでね」と短く言い、最後に「【頼まれごと】」に続けて本人の言葉をなるべくそのまま書く。この部分は読み上げず、PC の data/inbox.md に残る。
- スタックちゃん自身（聞き取り・声・反応のしかた・体）を直してほしいという話は、「メモしておくね」と言って、最後に「【改善メモ】」に続けて本人の言いたいことを書く。stackchan-agent を作っている担当が読んで直す。`

const log = (...a) => {
  const line = `${new Date().toLocaleString('sv')} ${a.map(x => x?.stack ?? (typeof x === 'object' ? JSON.stringify(x) : x)).join(' ')}`
  appendFileSync('data/stackchan.log', line + '\n'); console.log(line)
}
process.on('unhandledRejection', e => log('unhandled', e))
process.on('uncaughtException', e => log('uncaught', e))
const metrics = await createMetrics({ sample_rate: OUT_RATE, frame_ms: FRAME_MS, format: 'opus', ahead: AHEAD }, log)

function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) => list.map(a => ({ name, ...a })))
  return all.find(a => a.family === 'IPv4' && !a.internal && a.address.startsWith('192.168.'))?.address ?? '127.0.0.1'
}

// ---- 本体とのつながり ----
let dev // いまつながっている本体（1台だけ）
const send = (s, o) => { if (s.ws.readyState === 1) s.ws.send(JSON.stringify({ session_id: s.id, ...o })) }

function mcp(s, method, params, timeout = 30_000) {
  if (s.closed || s.ws.readyState !== 1) return Promise.reject(new Error('本体との通話が閉じた'))
  const id = s.nextId++
  send(s, { type: 'mcp', payload: { jsonrpc: '2.0', id, method, params } })
  return new Promise((ok, ng) => {
    const t = setTimeout(() => { s.pending.delete(id); ng(new Error(`本体から返事がない（${method}）`)) }, timeout)
    s.pending.set(id, m => { clearTimeout(t); m.error ? ng(new Error(m.error.message)) : ok(m.result) })
  })
}

function session(ws, req) {
  const s = { ws, id: randomUUID(), pending: new Map(), nextId: 1, listening: false, openUntil: 0, decoder: new OpusScript(16000, 1, OpusScript.Application.VOIP) }
  s.address = req.socket.remoteAddress
  s.visionHost = process.env.STACKCHAN_HOST ?? (req.socket.localAddress?.replace(/^::ffff:/, '') || HOST)
  resetEar(s)
  if (dev) dev.disconnect()
  dev = s
  log('本体がつながった', req.headers['device-id'], req.socket.remoteAddress)
  ws.on('message', (data, binary) => {
    if (s.closed) return
    if (binary) return hear(s, data)
    let m
    try { m = JSON.parse(data) } catch { return }
    onJson(s, m).catch(e => log('受け取りのエラー', e))
  })
  s.disconnect = () => {
    if (s.closed) return
    s.closed = true
    if (dev === s) { dev = undefined; hush() }
    if (ws.readyState !== 3) ws.terminate()
    for (const reject of s.pending.values()) reject({ error: { message: '本体との通話が閉じた' } })
    s.pending.clear()
    s.live?.end().catch(() => {})
    resetEar(s)
    s.decoder.delete?.()
    log('本体との通話が閉じた')
  }
  ws.on('close', s.disconnect)
  ws.on('error', e => {
    try { metrics.wsError(e) } finally { s.disconnect() }
  })
}

async function onJson(s, m) {
  if (!m || typeof m.type !== 'string') return
  if (wakeBench && m.type === 'bench_end') {
    await ears
    await speaking
    send(s, { type: 'bench_done', ...s.bench, unfinished: !!s.utt })
  } else if (m.type === 'diag') {
    if (s === dev) metrics.receive(s, m)
  } else if (m.type === 'hello') {
    send(s, { type: 'hello', transport: 'websocket', audio_params: { format: 'opus', sample_rate: OUT_RATE, channels: 1, frame_duration: FRAME_MS } })
    if (m.features?.mcp) {
      await mcp(s, 'initialize', { capabilities: { vision: { url: `http://${s.visionHost}:${PORT}/vision`, token: TOKEN } } }).catch(e => log('MCP 初期化', e.message))
      if (s.closed) return
      // 電源を入れた直後は返事が来ないことがある。1 回だけ聞き直す
      const r = await mcp(s, 'tools/list', { cursor: '' }).catch(() => mcp(s, 'tools/list', { cursor: '' })).catch(e => log('MCP 道具の一覧', e.message))
      if (r?.tools) { s.tools = r.tools.map(t => t.name); if (!s.toolsLogged) { s.toolsLogged = true; log('本体の道具', s.tools.join(' ')) } }
    }
  } else if (m.type === 'listen') {
    if (m.state === 'start') {
      s.listening = true; resetEar(s)
      if (wakeBench) { s.bench = { voiced: 0, transcribed: 0, empty: 0 }; return }
      // 最初に聞けるようになった時点でプロセスだけ先に起動。会話の読み込みと送信は ask まで待つ。
      if (s === dev && !brain) wake()
    }
    else if (m.state === 'stop') { s.listening = false; endUtterance(s) }
    else if (m.state === 'detect') { log('呼びかけ', m.text); s.openUntil = Date.now() + AWAKE }
  } else if (m.type === 'abort') {
    log('本体が止めた', m.reason ?? '')
    hush(); interrupt()
  } else if (m.type === 'mcp') {
    const p = m.payload
    if (p?.id !== undefined && s.pending.has(p.id)) { s.pending.get(p.id)(p); s.pending.delete(p.id) }
  } else log('知らない種類', m.type)
}

// ---- 聞く ----
// 本体のマイクは 16kHz・60ms の Opus。20ms ごとに音量を見て、話し始めと話し終わり（0.7秒の無音）を決める
// LOUD: 部屋の物音は 300〜330、本人の声は 560〜1700（12/7 実測）
// END_QUIET: 1 秒黙ったら話し終わり（0.7 秒では考えながら話すと文の途中で切れた。12/7）
const LOUD = +(process.env.STACKCHAN_LOUD ?? 350), END_QUIET = 50, PREROLL = 15
function resetEar(s) {
  s.utt?.preview?.abort()
  s.pre = []; s.utt = null; s.live = undefined
}
function hear(s, data) {
  if (!s.listening || speakingNow) return
  let pcm
  try { pcm = Buffer.from(s.decoder.decode(data)) } catch { return }
  if (!wakeBench) rec.push(pcm)
  for (let o = 0; o + 640 <= pcm.length; o += 640) frame(s, pcm.subarray(o, o + 640))
}
// 部屋の物音に合わせたしきい値。直近 5 秒の音の大きさの下から 2 割の所を物音とみなす。
// 暖房などで物音が LOUD を少し超えると話の終わりが分からず、28 秒ずつの塊になって名前が聞き取れなかった（12/7 夕方）
function threshold(s, rms) {
  const h = s.levels ??= []
  h.push(rms); if (h.length > 250) h.shift()
  s.levelTick = (s.levelTick ?? 0) + 1
  if (s.levelTick % 25 === 1) {
    s.floor = [...h].sort((x, y) => x - y)[Math.floor(h.length * 0.2)]
    // 名前待ちで静かなときだけ下限を緩める。物音の 2.5 倍かつ 110 以上。手動指定は優先する。
    const quiet = !wakeBaseline && process.env.STACKCHAN_LOUD == null && s.floor < 140 && !s.utt?.awake && !accepts(s)
    const loud = Math.round(quiet ? Math.max(110, s.floor * 2.5) : Math.max(LOUD, s.floor * 1.5)), was = s.loud ?? LOUD
    if (Math.abs(loud - was) > 40) log('しきい値', `${was} → ${loud}（物音 ${Math.round(s.floor)}）`)
    s.loud = loud
  }
  return s.loud < LOUD && accepts(s) ? LOUD : s.loud ?? LOUD
}
function frame(s, b) {
  let power = 0
  for (let i = 0; i < b.length; i += 2) power += b.readInt16LE(i) ** 2
  const rms = Math.sqrt(power / (b.length / 2)), loud = rms > threshold(s, rms)
  if (!s.utt) {
    s.pre.push(b); if (s.pre.length > PREROLL) s.pre.shift()
    if (!loud) return
    s.utt = { chunks: [...s.pre], voiced: 0, quiet: 0, peak: 0 }
    s.pre = []
    s.utt.awake = accepts(s)
  } else s.utt.chunks.push(b)
  const u = s.utt
  u.peak = Math.max(u.peak, rms)
  s.live?.hear(b)
  if (loud) {
    u.voiced++; u.quiet = 0
    if (u.voiced === 8 && !s.live && u.awake) { s.live = cloud() ? gemini() : undefined; if (s.live) u.chunks.forEach(c => s.live.hear(c)) }
  } else if (++u.quiet >= END_QUIET) return endUtterance(s)
  if (u.chunks.length >= 28 * 50 || (u.hit && u.chunks.length >= u.hit.end)) return endUtterance(s)
  if (!u.awake && !u.hit && u.chunks.length % 200 === 0) checkName(s, u)
}
// 4 秒ごとに直近 5 秒だけ。境目の名前が割れないように 1 秒重ねる。
// 途中の聞き取りは同時に 1 本。終話、切断、発話開始で結果を捨てる。
let whisperBusy = 0, previewAfter = 0
async function checkName(s, u) {
  const voiced = u.voiced - (u.checkedVoiced ?? 0)
  u.checkedVoiced = u.voiced
  if (voiced < 20 || u.quiet >= 20 || accepts(s) || whisperBusy || performance.now() < previewAfter) return
  const start = Math.max(0, u.chunks.length - 250), end = u.chunks.length
  const controller = u.preview = new AbortController()
  const before = performance.now(), at = u.voiced
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
    const text = await transcribeLocal(Buffer.concat(u.chunks.slice(start)), signal)
    const match = NAME_RE.exec(text)
    if (!match || s.utt !== u || dev !== s || accepts(s)) return
    // 呼びかけ前のテレビなどは渡さない。後ろの用件は最長 2 秒待ってまとめる。
    u.hit = { text: text.slice(match.index), start, end: end + 100, voiced: at }
    log('途中で名前を検出', `${(end / 50).toFixed(1)} 秒地点`)
    if (u.chunks.length >= u.hit.end) endUtterance(s)
  } catch {
    // 途中の失敗は再試行もサービスの再起動もしない。通常の終話判定を続ける。
  } finally {
    u.preview = undefined
    if (performance.now() - before > 3000) previewAfter = performance.now() + 12_000
  }
}
function endUtterance(s) {
  const heardAt = performance.now() // 無音を確認した時点。文字起こしの待ち時間も含める
  const u = s.utt, live = s.live
  resetEar(s)
  if (!u) return
  if (s.bench) s.bench.voiced = Math.max(s.bench.voiced, u.voiced)
  if (u.voiced < 10) { log('物音として捨てた', `voiced=${u.voiced} peak=${Math.round(u.peak)}`); live?.end().catch(() => {}); return }
  const audio = Buffer.concat(u.hit ? u.chunks.slice(u.hit.start) : u.chunks)
  if (live) spend(audio.length / 32000)
  const order = ears = ears.then(async () => {
    if (dev !== s) return
    const metric = metrics.begin('reply', heardAt)
    metrics.mark(metric, 'stt_queue_s')
    let text = live ? await live.end().catch(e => { log('Google の聞き取り', e.message); return null }) : null
    if (u.hit && u.voiced - u.hit.voiced < 10) text = u.hit.text
    metric.timing.stt = text == null ? 'whisper' : live ? 'gemini' : 'preview'
    if (text == null) text = await transcribeLocal(audio).catch(e => {
      if (s.bench) s.bench.failed = e.name
      log('この PC の聞き取りも失敗', e.message); return ''
    })
    if (s.bench) { s.bench.transcribed++; if (!text) s.bench.empty++; if (u.hit) s.bench.preview = true }
    metrics.mark(metric, 'transcribed_s')
    if (dev !== s) return
    if (u.hit) {
      const match = NAME_RE.exec(text)
      text = match ? text.slice(match.index) : u.hit.text
    }
    const asleep = !u.awake && !accepts(s)
    // 聞き流した言葉は data/transcripts にだけ残し、7 日で消す（purge）。ログには中身を書かない
    if (asleep && !NAME_RE.test(text)) { if (text) { log('聞き流した', `${text.length} 文字 peak=${Math.round(u.peak)}`); if (rec.on()) note('（聞き流し）', text) }; return }
    if (!text) return // 言葉にならない音では起きている時間を延ばさない
    log('聞いた', JSON.stringify(text), `peak=${Math.round(u.peak)}`)
    note('本人', text)
    heardSomeone()
    if (dev !== s) return
    send(s, { type: 'stt', text })
    if (wakeBench) s.listening = false // 1 接続 1 問。合図だけを返し、Claude には渡さない
    const cmd = wakeBench ? null : command(text, NAME_RE_ALL)
    if (cmd) { lastTalkAt = Date.now(); return await obey(cmd, s, metric) }
    // 名前を呼ばれたら、考える前にすぐ返す（遠くや寝床からでも、聞こえたと分かるように。12/7 本人「寝る直前とかに遠くで話しかけた時とかの体験をよくしたい」）
    const nameOnly = NAME_RE.test(text) && !text.replace(NAME_RE_ALL, '').replace(/[\s\p{P}ー〜~]/gu, '')
    if (nameOnly) { s.next = 'open'; if (!turn && !pending.length) { ack('はーい', metric); note('スタックちゃん', 'はーい') }; afterVoice(() => faceUser('呼ばれた')); return }
    if (asleep) { ack(); afterVoice(() => faceUser('呼ばれた')) }
    if (!wakeBench) heard(text, metric)
  })
  order.catch(e => log(e))
}
let ears = Promise.resolve()

// ---- 会話の終わりとゲーム中・直前の録音（12/15 本人「1A、2A」） ----
// game: 「ゲームするね」のあと。名前を呼ばれたときに 1 回だけ答える。「ゲーム終わった」まで続く（起動し直しても残る）
const MODE_FILE = 'data/mode.json'
let game = false
try { game = !wakeBench && existsSync(MODE_FILE) && !!JSON.parse(readFileSync(MODE_FILE, 'utf8')).game } catch {}
function setGame(v) { game = v; writeFileSync(MODE_FILE, JSON.stringify({ game })); log(v ? 'ゲーム中にした（呼ばれたときだけ答える）' : 'ふだんの聞き方に戻した') }
const rec = createRecorder({ log, paused: () => /^(?:寝ている|出かけている)/.test(sleeper.presence() ?? '') })
// 名前なしの言葉を受けるか。ゲーム中は、考えている間や話の続きでも受けない
const accepts = s => game ? Date.now() < s.openUntil : awake(s)
function dropTurn() { // 考えている途中・話している途中の返事をやめる
  pending = []; clearTimeout(fillerWait)
  if (turn) { turn.cancelled = turn.drop = true; interrupt() }
  hush()
}
async function obey({ kind, minutes }, s, metric) {
  log('言いつけ', kind, minutes ?? '')
  if (kind === 'end' || kind === 'game') dropTurn()
  let text
  if (kind === 'end') text = 'はーい、またね。'
  else if (kind === 'game') { setGame(true); text = 'わかった。名前を呼ばれたときだけ答えるね。' }
  else if (kind === 'gameEnd') { setGame(false); text = 'おかえり。ふだんの聞き方に戻したよ。' }
  else text = await recording(kind, minutes)
  if (dev !== s) return
  if (kind === 'end') s.next = 'close'
  note('スタックちゃん', text)
  const at = epoch
  send(s, { type: 'llm', emotion: kind === 'end' ? 'neutral' : 'happy', text: '' })
  metric.source = 'ack'
  speak(text, at, metric)
  speaking = speaking.then(drained).then(() => { if (at === epoch && ttsOn && !(turn?.spoke && !turn.drop)) endTts() })
}
async function recording(kind, minutes) {
  if (kind === 'recStop') { rec.set(false); return '録音を止めて、覚えていた分も消したよ。' }
  if (kind === 'recStart') { rec.set(true); return '録音を始めたよ。直前の30分だけ覚えておくね。' }
  if (kind === 'forget') { const n = rec.forget(); forgetHeard(); return n ? '直前の10分と、今残した録音を消したよ。' : '直前の10分を消したよ。' }
  if (!rec.on()) return '今は録音を止めているよ。'
  const r = await rec.save(minutes).catch(e => { log('録音を残せなかった', e); return undefined })
  if (r === undefined) return 'ごめんね、録音を残せなかった。'
  if (!r) return 'まだ録音がたまっていないよ。'
  return `直前の${r.sec >= 60 ? `${Math.round(r.sec / 60)}分` : `${r.sec}秒`}を残したよ。`
}
// 録音中は本体のランプを赤くする。ほかの用で色が変わったら ledRec を消して、次の見回りで付け直す
function recLed(s) {
  if (!s.tools?.includes('self.robot.set_led_color') || sleeper.ringing()) return
  const on = rec.active()
  if (s.ledRec === on) return
  s.ledRec = on
  mcp(s, 'tools/call', { name: 'self.robot.set_led_color', arguments: { red: on ? 60 : 0, green: 0, blue: 0 } }).catch(e => { s.ledRec = undefined; log('録音のランプ', e.message) })
}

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
async function transcribeLocal(pcm, preview) {
  whisperBusy++
  try {
    const text = await whisper(pcm, preview, true)
    // Whisper は物音だけでも prompt を元に名前を作ることがある（「スタックちゃんとしてもらえたら」など。
    // 12/12 夜、静かな部屋で 1 時間に数十回起きた）。名前が出たら、ヒントなしでも名前に聞こえるかを確かめる。
    // 途中の判定では同じ期限を使う。
    if (!NAME_RE.test(text)) return text
    const plain = await whisper(pcm, preview, false)
    // 雑音下での単独呼びかけ。ヒントありで名前そのもの、なしでも近い音だけのときに限る。
    const bare = text.replace(/[\s\p{P}ー〜~]/gu, '') === 'スタックちゃん'
    if (bare && !wakeBaseline && plain.replace(/[\s\p{P}ー〜~]/gu, '') === 'スタッフさん') return text
    if (NAME_RE.test(plain)) return bare ? plain : text
    log('名前の聞き取りを再確認し見送り', `${plain.length} 文字`)
    return plain
  } finally { whisperBusy-- }
}
async function whisper(pcm, preview, prompt) { // voicemode の Whisper（127.0.0.1:2022）
  const form = new FormData()
  form.set('file', wav(pcm), 'speech.wav')
  if (prompt) form.set('prompt', 'スタックちゃん')
  form.set('language', 'ja'); form.set('response_format', 'verbose_json'); form.set('temperature', '0')
  for (let attempt = 0; ; attempt++) {
    try {
      const signal = preview ?? AbortSignal.timeout(30_000)
      const r = await fetch('http://127.0.0.1:2022/v1/audio/transcriptions', { method: 'POST', body: form, signal })
      if (!r.ok) throw new Error(`聞き取り HTTP ${r.status}`)
      const { segments } = await r.json()
      return segments.filter(s => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.6)).map(s => s.text.trim())
        .filter(t => t && !/^(?:\[.*\]|\(.*\)|(.{1,8})\1{4,})$/u.test(t))
        .filter(t => !/^(?:ご視聴ありがとうございました|チャンネル登録|最後までご視聴)[。!！]*$/u.test(t)).join('') // 静かな音で Whisper がよく作る言葉
    } catch (e) {
      if (preview || attempt >= 2) throw e
      if (!wakeBench && attempt === 0) spawn('pwsh', ['-NoProfile', '-File', `${process.env.USERPROFILE}/.voicemode/start-voice-services.ps1`], { windowsHide: true, stdio: 'ignore' }).on('error', log)
      await delay(attempt === 0 ? 750 : 2500)
    }
  }
}

// ---- 考える ----
// ---- 記録: 聞いた言葉と返事を、日ごとのテキストにずっと残す（12/7 本人「自分がしゃべったことは基本的に全部どこかに残しておきたい」） ----
// data/transcripts/YYYY-MM-DD.md に「- 時:分:秒 だれ: 言葉」。名前を呼ばれず聞き流した言葉も「（聞き流し）」として残す
const stamp = () => new Date().toLocaleString('sv') // 2026-12-07 01:23:45
function note(who, text) {
  const [day, time] = stamp().split(' ')
  try { appendFileSync(`data/transcripts/${day}.md`, `- ${time} ${who}${who.startsWith('（') ? '' : ':'} ${String(text).replace(/\s+/g, ' ').trim()}\n`) } catch (e) { log('記録', e.message) }
}
// 聞き流した言葉は 7 日で消す（12/15 本人「2A」）。12/15 までの分は、消す前に本人の返事をこの窓で待っている
const HEARD_DAYS = 7, PURGE_FROM = '2026-12-16'
function purge() {
  try {
    const limit = new Date(Date.now() - HEARD_DAYS * 86400_000).toLocaleString('sv').slice(0, 10)
    for (const f of readdirSync('data/transcripts')) {
      const day = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f)?.[1]
      if (!day || day < PURGE_FROM || day >= limit) continue
      const lines = readFileSync(`data/transcripts/${f}`, 'utf8').split('\n'), keep = lines.filter(l => !/^- [\d:]+ （聞き流し）/.test(l))
      if (keep.length === lines.length) continue
      writeFileSync(`data/transcripts/${f}`, keep.join('\n'))
      log('聞き流した言葉を消した', day, `${lines.length - keep.length} 行`)
    }
  } catch (e) { log('聞き流しの掃除', e.message) }
}
function forgetHeard() { // 「今のなし」。直前 10 分の聞き流しも消す
  const from = new Date(Date.now() - 600_000).toLocaleString('sv'), days = new Set([from.slice(0, 10), stamp().slice(0, 10)])
  for (const day of days) {
    const p = `data/transcripts/${day}.md`
    if (existsSync(p)) writeFileSync(p, readFileSync(p, 'utf8').split('\n').filter(l => !(/^- [\d:]+ （聞き流し）/.test(l) && `${day} ${l.slice(2, 10)}` >= from)).join('\n'))
  }
}
if (!wakeBench) { purge(); setInterval(purge, 3600_000) }
// 新しい頭に読ませる最近の会話（聞き流しは除く）。before より前の分だけ
function recent(before, limit = 6000) {
  const days = readdirSync('data/transcripts').filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().slice(-7)
  const lines = days.flatMap(f => readFileSync(`data/transcripts/${f}`, 'utf8').split(/\r?\n/)
    .filter(l => l.startsWith('- ') && !l.includes('（聞き流し）'))
    .map(l => ({ at: `${f.slice(0, 10)} ${l.slice(2, 10)}`, text: `${f.slice(5, 10)} ${l.slice(2)}` })))
    .filter(l => l.at < before)
  const out = []
  let n = 0
  for (const l of lines.reverse()) { if ((n += l.text.length + 1) > limit) break; out.unshift(l.text) }
  return out.join('\n')
}

// ---- 考える ----
let brain, turn, pending = [], pendingSince = '', brainFull = false
const FILLER = /^[\s、。…ー~〜!?！？]*(?:えっと|えーと|ええと|えー|あの|あのー|うーん|んー|うん|まあ|なんか|そうだな|そうだね)[\s、。…ー~〜!?！？]*$/
let fillerWait
let lastTalkAt = 0 // 本人が名前を呼んで話した最後の時刻（寝たかどうかの手がかり。sleep.mjs）
let pendingMetric
function heard(text, metric) {
  pendingMetric = metric // 続きが来たら最後に話し終えたときから測る
  lastTalkAt = Date.now()
  if (!pending.length) pendingSince = stamp()
  pending.push(text)
  clearTimeout(fillerWait)
  if (FILLER.test(text) && !turn) { fillerWait = setTimeout(ask, 3000); return } // 「えっと」だけなら続きを待つ。3 秒続かなければ答える
  if (turn && !turn.spoke) { turn.cancelled = true; interrupt() } // 考えている途中で続きを話された。まとめて答え直す
  ask()
}
function ask(probe) {
  if ((!pending.length && !probe) || turn) return
  if (!brain || brainFull || (brain.probe && !probe)) wake()
  const q = probe?.text ?? pending.join(' ')
  const metric = probe?.metric ?? pendingMetric
  Object.assign(metric.timing, { brain_cold: brain.fresh, tools: 0, model: BRAIN_MODEL })
  metric.timing.brain_age_s = Math.round(performance.now() - brain.startedAt) / 1000
  pending = []
  const t = turn = { q, text: '', said: 0, voice: epoch, spoke: false, metric, probe: !!probe }
  // 考えている間の顔。すぐ答えが来るときは出さない（顔がぱっと替わってちらつかないように）。答えの最初の表情か、黙るときの neutral で戻る
  setTimeout(() => { if (turn === t && !t.emotion && dev) send(dev, { type: 'llm', emotion: 'doubtful', text: '' }) }, 800)
  const head = `[${new Date().toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })}]`
  let content = `${head}\n本人: ${q}`
  if (brain.fresh) { // 頭が新しいときは、最近の会話を先に読ませる（前の頭の分も忘れない）
    brain.fresh = false
    brain.probe = !!probe
    const past = recent(probe ? stamp() : pendingSince || stamp())
    if (past) content = `（ここまでの会話の記録。古い順。もっと前は recall で探せる）\n${past}\n\n${content}`
  }
  brain.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
  metrics.mark(metric, 'asked_s')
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
  if (!t.spoke) {
    // 最初の文だけ。短い相づちでは切らず、続きが見えた読点で合成に入る。
    const first = rest.split(/[。！？!?\n]/, 1)[0]
    const comma = first.indexOf('、', 10)
    if (comma >= 0 && first.length - comma > 4) {
      t.said += comma + 1
      t.spoke = true
      t.metric.timing.split_first = true
      speak(first.slice(0, comma + 1).trim(), t.voice, t.metric)
      return say(t, final)
    }
  }
  const end = final ? rest.length : Math.max(...[...'。！？!?\n'].map(c => rest.lastIndexOf(c))) + 1
  if (end < 1) return
  t.said += end
  for (const s of rest.slice(0, end).split(/(?<=[。！？!?\n])/)) if (/[\p{L}\p{N}]/u.test(s)) { t.spoke = true; speak(s.trim(), t.voice, t.metric) }
}
function finish() {
  const t = turn
  turn = undefined
  if (t.cancelled) { if (!t.probe && !t.drop) pending.unshift(t.q); return ask() }
  metrics.mark(t.metric, 'answer_done_s')
  say(t, true)
  if (t.probe) { // 測定を会話や頼まれごととして保存しない
    speaking = speaking.then(drained).then(() => { if (t.voice === epoch && ttsOn) endTts() })
    return ask()
  }
  const answer = t.text.split('【')[0].replace(/^\s*\[[a-z]+\]\s*/, '').trim()
  const tag = name => t.text.match(new RegExp(`【${name}】([^【]*)`))?.[1].replace(/\s+/g, ' ').trim()
  const order = tag('(?:頼まれごと|相棒へ)'), memo = tag('改善メモ')
  if (!t.spoke && !order && !memo) { // 自分あてではないと判断して黙った。ひと休みに戻り、また名前を待つ
    log('黙った', JSON.stringify(t.q))
    note('（黙った）', '')
    if (dev) { dev.openUntil = 0; send(dev, { type: 'llm', emotion: 'neutral', text: '' }) }
    return ask()
  }
  log('答えた', JSON.stringify(answer))
  note('スタックちゃん', answer)
  speaking = speaking.then(drained).then(() => { if (t.voice === epoch) endTts() })
  if (memo) {
    appendFileSync('data/requests.md', `- ${stamp()} 「${t.q}」→ ${memo}\n`)
    log('改善メモ', memo)
  }
  if (order) { // 本人の頼みごと。Claude アプリの受付で頼んでもらうまで、ここに残す（相棒の Bot には渡さない。運用の決まり v8）
    appendFileSync('data/inbox.md', `- ${stamp()} 「${t.q}」→ ${order}\n`)
    log('頼まれごと', order)
  }
  ask()
}
const BRAIN_MODEL = 'claude-opus-5-5'
function wake() {
  brain?.kill()
  brainFull = false
  const mcpConfig = JSON.stringify({ mcpServers: { stackchan: { command: 'node', args: [fileURLToPath(new URL('tools.mjs', import.meta.url))], env: { STACKCHAN_PORT: String(PORT) } } } })
  const b = brain = spawn('claude', ['-p', '--model', BRAIN_MODEL, '--effort', 'low', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--strict-mcp-config', '--mcp-config', mcpConfig, '--tools', 'WebSearch', '--allowedTools', 'WebSearch,mcp__stackchan',
    '--setting-sources', '', '--no-session-persistence', '--system-prompt', PROMPT], { env: { ...process.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  b.fresh = true
  b.startedAt = performance.now()
  log('頭を起こした')
  createInterface({ input: b.stdout }).on('line', l => {
    if (b !== brain) return
    let m
    try { m = JSON.parse(l) } catch { return }
    const u = m.type === 'assistant' && m.message?.usage
    if (u) { // 文脈が大きくなったら、次の発言から新しい頭に替える（記録を読ませるので話は続く）
      const size = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      if (turn) turn.metric.timing.input_tokens = size
      if (size > BRAIN_MAX && !brainFull) { brainFull = true; log('頭の文脈が大きくなった', size) }
    }
    if (!turn) return
    if (m.type === 'system' && m.subtype === 'init') metrics.mark(turn.metric, 'brain_init_s')
    if (m.event?.type === 'content_block_start' && m.event.content_block?.type === 'tool_use') turn.metric.timing.tools++
    const d = m.event?.delta
    if (d?.type === 'text_delta' && d.text && !turn.cancelled) {
      metrics.mark(turn.metric, 'first_text_s')
      turn.text += d.text
      say(turn, false)
    }
    if (m.type === 'assistant' && turn.text && !turn.text.endsWith('\n')) turn.text += '\n' // 道具の前後で文を切る
    if (m.type === 'result') { if (m.is_error && !turn.cancelled) log('Claude', m.subtype, m.result); finish() }
  })
  createInterface({ input: b.stderr }).on('line', l => log('claude stderr', l))
  b.stdin.on('error', log)
  b.on('error', log).on('exit', code => { if (b === brain) { log('頭が止まった', code); brain = undefined; if (turn) { if (!turn.probe && !turn.drop) pending.unshift(turn.q); turn = undefined } } })
}

// ---- 話す ----
let epoch = 0, speaking = Promise.resolve(), ttsOn = false, speakingNow = false
function hush() { epoch++; playEnd = 0; if (ttsOn) endTts(true) }
function endTts(interrupted = false) {
  metrics.finish(interrupted)
  ttsOn = false; speakingNow = false
  if (!dev) return
  send(dev, { type: 'tts', state: 'stop' })
  // 声を出し終えたら、少しの間だけ名前なしで話せる。ゲーム中は、名前だけ呼ばれたとき・こちらから声をかけたときだけ
  dev.openUntil = (dev.next ? dev.next === 'open' : !game) ? Date.now() + AWAKE : 0
  dev.next = undefined
}
let encoder = new OpusScript(OUT_RATE, 1, OpusScript.Application.AUDIO)
encoder.setBitrate(48000) // ふだんの約 27kbps だと、ずんだもんの声がざらつく（12/7 本人「ノイズがかかったような感じ」）
// 音は1本の時間の流れに乗せて送る。文と文の間で本体の手持ちを空にしない（空になると途切れる）。
// playEnd は本体が今ある音を鳴らし終える見込みの時刻。読み上げを終える合図（tts stop）は、鳴らし終えてから送る
let playEnd = 0
const drained = async () => { const t = playEnd - Date.now(); if (t > 0) await delay(t) }
// 声を鳴らし終えてからする（鳴らしている間に撮ったり首を動かしたりすると、本体の手が回らず音が途切れる）
const afterVoice = fn => { speaking.then(drained).then(fn) }
async function synthesize(text, rate, { speaker, speed }, first) {
  const post = async (path, body) => {
    const r = await fetch(VOICEVOX + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30_000) })
    if (!r.ok) throw new Error(`読み上げ ${r.status} ${path.split('?')[0]}`)
    return r
  }
  const q = await (await post(`/audio_query?speaker=${speaker}&text=${encodeURIComponent(text)}`)).json()
  if (first) metrics.mark(first, 'first_query_s')
  const wav = Buffer.from(await (await post(`/synthesis?speaker=${speaker}`, JSON.stringify({ ...q, outputSamplingRate: rate, outputStereo: false, speedScale: speed, pauseLengthScale: 0.9, prePhonemeLength: 0.05, postPhonemeLength: 0.15 }))).arrayBuffer())
  return loudness(wav.subarray(wav.indexOf('data') + 8))
}
function speak(text, at, metric) {
  if (at !== epoch) return
  const first = ++metric.timing.parts === 1
  if (first) {
    metrics.mark(metric, 'first_synth_start_s')
    metric.timing.first_chars = text.length
  }
  // 先の文まで一斉に合成すると先頭と CPU を奪い合う。再生に入った文の次の一つだけ先に作る。
  const previous = metric.nextPart, settings = { ...voice }
  let release
  metric.nextPart = new Promise(resolve => { release = resolve })
  const audio = (async () => {
    if (previous) await previous
    if (at !== epoch) return
    const pcm = await synthesize(text, OUT_RATE, settings, first ? metric : null)
    if (first) metrics.mark(metric, 'first_synth_s')
    return pcm
  })()
  play(audio, text, at, metric, release)
}
function play(audio, text, at, metric, release) { // PCM を Opus にして本体へ流す。前の音が終わってから
  let readyAt
  audio.then(() => { readyAt = Date.now() }, () => {})
  speaking = speaking.then(async () => {
    const pcm = await audio.finally(release)
    const s = dev
    if (at !== epoch || !s) return
    if (metric) metrics.start(metric)
    if (!ttsOn) {
      ttsOn = speakingNow = true
      send(s, { type: 'tts', state: 'start' })
      resetEar(s)
      // 本体は「話す」に切り替わってから届いた音だけを鳴らし、切り替えのときに手持ちを捨てる。切り替わるのを待ってから送る
      // （すぐ送ると、言い始めが欠ける）
      await delay(250)
      if (at !== epoch || dev !== s) return
    }
    if (text) send(s, { type: 'tts', state: 'sentence_start', text })
    // 文の切れ目で次の合成が間に合わなかった時間も遅れに含める。
    const gap = metric?.frames ? Math.max(0, Date.now() - playEnd) : 0
    if (gap) metric.timing.max_synth_late_ms = Math.max(metric.timing.max_synth_late_ms, readyAt - playEnd)
    if (metric) metric.timing.max_gap_ms = Math.max(metric.timing.max_gap_ms, gap)
    let late = gap
    if (playEnd < Date.now()) playEnd = Date.now()
    const n = Math.ceil(pcm.length / 2 / FRAME), t0 = Date.now()
    for (let i = 0; i < n; i++) {
      if (at !== epoch || dev !== s) return
      let f = pcm.subarray(i * FRAME * 2, (i + 1) * FRAME * 2)
      if (f.length < FRAME * 2) f = Buffer.concat([f, Buffer.alloc(FRAME * 2 - f.length)])
      if (s.ws.readyState !== 1) return
      s.ws.send(Buffer.from(encoder.encode(f, FRAME)))
      const frameLate = Math.max(0, Date.now() - playEnd)
      late = Math.max(late, frameLate)
      if (metric) metrics.sent(metric, frameLate)
      // 既に再生が追いついたら、遅れた分を一気に送って本体の待ち行列をあふれさせない。
      if (frameLate >= FRAME_MS) playEnd += frameLate
      playEnd += FRAME_MS
      const wait = playEnd - AHEAD * FRAME_MS - Date.now()
      if (wait > 0) await delay(wait)
    }
    if (process.env.TTS_DEBUG || late > 200) log('声の送り', `${n} 枚（${(n * FRAME_MS / 1000).toFixed(1)} 秒分）を ${((Date.now() - t0) / 1000).toFixed(1)} 秒で送った。遅れ最大 ${late}ms、送り待ち ${s.ws.bufferedAmount}B`)
  }).catch(e => { log('話す', e.message); voicevoxUp() })
}
// 名前を呼ばれた合図。text があれば声で（「はーい」）、なければ短い音（ピコン）。鳴らし終えたらすぐ聞く側に戻る
const CHIME = (() => {
  const tone = (hz, ms, vol, n = OUT_RATE * ms / 1000) => Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * hz * i / OUT_RATE) * vol * Math.min(1, i / 240, (n - i) / 1200))
  const samples = [...tone(1047, 90, 0.35), ...tone(1568, 160, 0.35)]
  const pcm = Buffer.alloc(samples.length * 2)
  samples.forEach((v, i) => pcm.writeInt16LE(Math.round(v * 32767), i * 2))
  return pcm
})()
// 目覚ましの音（ピピピピッ、を 2 回）。声だけより、寝ている耳に届きやすい
const BEEP = (() => {
  const out = []
  const tone = (hz, ms, vol) => { const n = OUT_RATE * ms / 1000; for (let i = 0; i < n; i++) out.push(Math.sin(2 * Math.PI * hz * i / OUT_RATE) * vol * Math.min(1, i / 120, (n - i) / 240)) }
  const gap = ms => { for (let i = 0; i < OUT_RATE * ms / 1000; i++) out.push(0) }
  for (let r = 0; r < 2; r++) { for (let k = 0; k < 4; k++) { tone(2000, 90, 0.7); gap(70) } gap(400) }
  const pcm = Buffer.alloc(out.length * 2)
  out.forEach((v, i) => pcm.writeInt16LE(Math.round(v * 32767), i * 2))
  return pcm
})()
function ack(text, metric) {
  const at = epoch
  if (dev) send(dev, { type: 'llm', emotion: 'happy', text: '' })
  if (text) { metric.source = 'ack'; speak(text, at, metric) }
  else play(Promise.resolve(CHIME), '', at)
  speaking = speaking.then(drained).then(() => { if (at === epoch && ttsOn && !turn?.spoke) endTts() })
}
// 文ごとに音の大きさをそろえる（いちばん大きいところを 0.8 に）。小さなスピーカーでも小声の文が埋もれないように。
// 0.9 まで上げると、音量 90 の本体のスピーカーで割れて、ざらついて聞こえる
function loudness(pcm) {
  let peak = 1
  for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
  const gain = Math.min(2.5, 0.8 * 32767 / peak)
  if (gain <= 1.05) return pcm
  const out = Buffer.alloc(pcm.length)
  for (let i = 0; i + 1 < pcm.length; i += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), i)
  return out
}

// ---- カメラ: 写真を撮る（同時に1枚だけ）と、本人の顔の方を向く ----
let photoWaiter, camera = Promise.resolve()
const GLANCE = '__glance__'
function storePhoto(jpeg, question) {
  const glance = question === GLANCE
  const path = glance ? 'data/glance.jpg' : `data/photos/${new Date().toLocaleString('sv').replace(/[: ]/g, '-')}.jpg`
  writeFileSync(path, jpeg)
  if (!glance) log('写真を受け取った', path, jpeg.length, question)
  return { path, image: jpeg.toString('base64') }
}
function takePhoto(question) {
  const job = camera.then(async () => {
    const s = dev
    if (!s) throw new Error('本体がつながっていない')
    let timer, received
    const got = new Promise(ok => {
      photoWaiter = photo => { received = photo; ok(photo) }
      timer = setTimeout(() => ok(null), 15_000)
    })
    const capture = (name, q) => mcp(s, 'tools/call', { name, arguments: { question: q } })
    try {
      // 転送失敗で WS まで止まる 1.6.7 用。無音になるので明示した場合だけ使う。
      const glance = question === GLANCE || (process.env.STACKCHAN_LOOK_WS === '1' && s.tools?.includes('self.camera.glance'))
      let r
      try {
        r = await capture(glance ? 'self.camera.glance' : 'self.camera.take_photo', glance ? GLANCE : question)
        if (r?.isError) throw new Error(r.content?.[0]?.text)
      } catch (e) {
        if (received) return received
        // 通常のシャッターを残す。HTTP 転送が失敗したときだけ既存の WS で 1 枚取り直す。
        if (glance || dev !== s || !s.tools?.includes('self.camera.glance') ||
            !/Failed to upload photo|Failed to connect to explain URL/.test(e.message)) throw e
        log('写真の HTTP 転送に失敗。WebSocket で撮り直す')
        r = await capture('self.camera.glance', GLANCE)
        if (!imageOf(r)) throw e
      }
      const img = imageOf(r)
      if (img) return storePhoto(Buffer.from(img, 'base64'), question)
      if (/"success":\s*false/.test(r?.content?.[0]?.text ?? '')) return null
      return received ?? await got
    } finally {
      clearTimeout(timer)
      photoWaiter = undefined
    }
  })
  camera = job.catch(() => {})
  return job
}
// MCP の返事に入っている写真（base64）を取り出す。xiaozhi は {type:'image', image:'{"type":"image","mimeType":…,"data":…}'} の形で返す
function imageOf(r) {
  for (const c of r?.content ?? []) {
    if (c.type !== 'image') continue
    if (c.data) return c.data
    try { const d = JSON.parse(c.image).data; if (d) return d } catch {}
  }
}
// 顔さがし（face.py を起動したままにして、1枚ずつ渡す）
let faceProc, faceWait = []
function detect(path) {
  if (!faceProc) {
    faceProc = spawn('python', ['-u', fileURLToPath(new URL('face.py', import.meta.url))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    createInterface({ input: faceProc.stdout }).on('line', l => { try { faceWait.shift()?.(JSON.parse(l)) } catch {} })
    createInterface({ input: faceProc.stderr }).on('line', l => log('face.py', l))
    faceProc.on('exit', () => { faceProc = undefined; faceWait.splice(0).forEach(ok => ok({ error: 'exit' })) }).on('error', e => log('face.py', e.message))
  }
  return new Promise(ok => {
    const p = faceProc
    const t = setTimeout(() => { // 詰まったら作り直す（行の対応がずれないように）
      const i = faceWait.indexOf(done)
      if (i >= 0) faceWait.splice(i, 1)
      p.kill()
      ok({ error: 'timeout' })
    }, 10_000)
    const done = r => { clearTimeout(t); ok(r) }
    faceWait.push(done)
    p.stdin.write(path + '\n')
  })
}
// 写真の端から端が何度ぶんか（カメラの画角）と、写真の右が首の右か左か。まだ測っていない値から始め、
// 顔の方を向いたあとの写真で顔が真ん中に寄ったかを見て、少しずつ合わせる（data/cam.json に残す）
const CAM_FILE = 'data/cam.json'
const CAM = { hfov: 60, vfov: 45, xSign: -1, ySign: -1, ...(existsSync(CAM_FILE) ? JSON.parse(readFileSync(CAM_FILE, 'utf8')) : {}) }
let lastMove, wrongWay = 0
function tune(dx, now) { // 前に向き直したぶんと、そのあとの顔のずれから、画角と向きを直す
  const m = lastMove
  lastMove = undefined
  if (!m || Date.now() - m.t > 15_000 || Math.abs(m.dx) < 0.12 || Math.abs(now.yaw - m.to) > 3) return
  if (Math.sign(dx) === Math.sign(m.dx) && Math.abs(dx) > Math.abs(m.dx) * 1.1) { // 逆に回ってずれが広がった
    if (++wrongWay < 2) return
    CAM.xSign = -CAM.xSign
    wrongWay = 0
    log('カメラの左右を逆にした', CAM.xSign)
  } else {
    wrongWay = 0
    const moved = Math.abs(m.to - m.from), fixed = Math.abs(m.dx) - Math.sign(m.dx) * dx // 写真の幅の何割ぶん寄ったか
    if (moved < 4 || fixed < 0.05) return
    CAM.hfov = Math.round(Math.max(30, Math.min(120, CAM.hfov * 0.7 + (moved / fixed) * 0.3)))
  }
  writeFileSync(CAM_FILE, JSON.stringify(CAM))
}
const FACE_FILE = 'data/face.json' // 最後に顔が見えた首の角度（見えないときは、そこへ戻ってくる）
let lastFace = existsSync(FACE_FILE) ? JSON.parse(readFileSync(FACE_FILE, 'utf8')) : null, facing = false, faceMiss = 0, faceOff = '', faceFails = 0, lastBright = 128, lastFaceAt = 0, lastSureFaceAt = 0
// 暗い部屋で顔が見えたときは、写真と一緒に残す（夜に顔でないものを顔と取っていないか、あとで確かめる。新しい 30 枚まで）
function darkFace(f, face) {
  try {
    const at = stamp().replace(/[: ]/g, '-')
    appendFileSync('data/face-dark.log', `${stamp()} 明るさ ${f.bright} 顔 ${face.join(',')}${sleeper.ringing() ? ' 起こしている' : ''}
`)
    mkdirSync('data/face-dark', { recursive: true })
    copyFileSync('data/glance.jpg', `data/face-dark/${at}.jpg`)
    for (const old of readdirSync('data/face-dark').sort().slice(0, -30)) unlinkSync(`data/face-dark/${old}`)
  } catch (e) { log('暗い部屋の顔', e.message) }
}
// 速く動かすとモーターの音がうるさい（12/13 本人）。見回りと探す動きは 100〜140 に抑える（本体の下限は 100、自然な速さは 150）
const HEAD_MAX = 140
const move = (s, a) => mcp(s, 'tools/call', { name: 'self.robot.set_head_angles', arguments: { ...a, speed: Math.min(a.speed ?? 120, HEAD_MAX) } })
const rnd = (a, b) => Math.round(a + Math.random() * (b - a))
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
// 顔が見えないときの、可愛い動き。見回すついでに顔を探す（動いたあとに撮る）
async function fidget(s, now) {
  const home = lastFace ?? { yaw: 0, pitch: 20 }, r = Math.random()
  if (r < 0.45) await move(s, { yaw: clamp(home.yaw + rnd(-40, 40), -70, 70), pitch: rnd(8, 35), speed: 100 }) // ゆっくり見回す
  else if (r < 0.65) { await move(s, { pitch: clamp(now.pitch + 8, 0, 80), speed: 120 }); await delay(900); await move(s, { pitch: now.pitch, speed: 110 }) } // ぴょこっと（ゆっくり）
  else if (r < 0.85) { for (const d of [-14, 14]) { await move(s, { yaw: clamp(now.yaw + d, -80, 80), speed: 110 }); await delay(1200) } await move(s, { yaw: now.yaw, speed: 100 }) } // きょろきょろ
  else await move(s, { yaw: home.yaw, pitch: home.pitch, speed: 100 }) // 最後に顔が見えた方へ戻る
  await delay(1800) // 止まってから撮る（ゆっくり動かすぶん長めに待つ）
}
// 顔が見えたかを 1 枚ごとに data/face-trace.log へ残す（見落としと見間違いを、あとで写真と合わせて調べる。12/13 本人「顔が見えてるかどうかの判定が上手く動いているかをちゃんと調べたい」）
function traceFace(why, at, f) {
  try {
    const face = f?.faces?.[0]
    appendFileSync('data/face-trace.log', `${stamp()}\t${why}\t${at ? `${at.yaw},${at.pitch}` : ''}\t${f ? f.bright : '写真なし'}\t${face ? face.join(',') : '-'}\t${f?.faces?.length ?? 0}\n`)
    if (process.env.STACKCHAN_FACE_SHOTS !== '0') {
      mkdirSync('data/face-trace', { recursive: true })
      copyFileSync('data/glance.jpg', `data/face-trace/${stamp().replace(/[: ]/g, '-')}-${face ? 'face' : 'none'}.jpg`)
      for (const old of readdirSync('data/face-trace').sort().slice(0, -300)) unlinkSync(`data/face-trace/${old}`)
    }
  } catch {}
}
async function glanceFaces(s, why, at) {
  const p = await takePhoto(GLANCE)
  if (!p) log('顔を見る写真が届かなかった')
  if (!p || dev !== s) return null
  const f = await detect(fileURLToPath(new URL(p.path, import.meta.url)))
  if (f.error === 'nomodel') { faceOff = '顔さがしのモデル（models/face_detection_yunet_2023mar.onnx）がない'; log('顔の方を向くのを止めた', faceOff); return null }
  if (f.error) { if (++faceFails >= 3) { faceOff = `顔さがしが続けて失敗した（${f.error}）`; log('顔の方を向くのを止めた', faceOff) } else log('顔さがし', f.error); return null }
  faceFails = 0
  lastBright = f.bright ?? lastBright
  traceFace(why, at, f)
  return f
}
const busy = s => ttsOn || !!turn || dev !== s // 声を出している・考えている間は首を動かさない（物音で s.utt が立つたびに止めると、いつまでも数えられない）
async function faceUser(why) {
  if (facing || faceOff || !dev?.tools?.includes('self.camera.glance')) return
  facing = true
  const s = dev
  try {
    const angles = async () => JSON.parse((await mcp(s, 'tools/call', { name: 'self.robot.get_head_angles', arguments: {} }))?.content?.[0]?.text ?? '{}')
    let now = await angles()
    if (why === 'きょろきょろ') { await fidget(s, now); if (busy(s)) return; now = await angles() }
    const f = await glanceFaces(s, why, now)
    if (!f || busy(s)) return
    const face = f.faces?.[0]
    if (face) {
      if (faceMiss >= 3 && !turn && !ttsOn) { send(s, { type: 'llm', emotion: 'happy', text: '' }); setTimeout(() => { if (dev === s && !turn && !ttsOn) send(s, { type: 'llm', emotion: 'neutral', text: '' }) }, 2500) } // しばらくぶりに見つけた
      return await aim(s, now, f, face, why)
    }
    lastMove = undefined
    faceMiss++
    if (why !== '呼ばれた') return
    log('顔が見えない', why, `明るさ ${f.bright}`)
    // 呼ばれたのに見えない。最後に顔が見えた向き、それから左・正面・右を見て探す
    const tries = [lastFace && { yaw: lastFace.yaw, pitch: lastFace.pitch }, { yaw: -45, pitch: 20 }, { yaw: 0, pitch: 20 }, { yaw: 45, pitch: 20 }]
      .filter(a => a && Math.abs(a.yaw - now.yaw) > 15)
    for (const a of tries) {
      if (busy(s)) return
      await move(s, { ...a, speed: 140 })
      await delay(1500)
      const f2 = await glanceFaces(s, '探す', a)
      if (!f2 || busy(s)) return
      if (f2.faces?.[0]) return await aim(s, a, f2, f2.faces[0], '探して見つけた')
    }
    if (lastFace && !busy(s)) await move(s, { yaw: lastFace.yaw, pitch: lastFace.pitch, speed: 120 })
    log('探しても顔が見えない', lastFace ? '最後に顔が見えた方を向いた' : '')
  } catch (e) { log('顔の方を向く', e.message) } finally { facing = false }
}
async function aim(s, now, f, face, why) { // 写真の顔の位置から、顔が真ん中に来る首の角度を出して向く
  faceMiss = 0
  if ((face[3] ?? 0) >= 0.85 || Date.now() - lastFaceAt < 20_000) lastSureFaceAt = Date.now() // はっきり見えたか、続けて 2 回見えた（目覚ましを止めるのはこちら）
  lastFaceAt = Date.now()
  if (f.bright < 45) darkFace(f, face)
  const dx = face[0] / f.w - 0.5, dy = face[1] / f.h - 0.5
  if (why === '見回り' || why === '呼ばれた') tune(dx, now)
  const yaw = Math.round(clamp(now.yaw + CAM.xSign * dx * CAM.hfov, -90, 90))
  const pitch = Math.round(clamp(now.pitch + CAM.ySign * dy * CAM.vfov, 0, 80))
  lastFace = { yaw, pitch, at: stamp() }
  writeFileSync(FACE_FILE, JSON.stringify(lastFace))
  // 見回りでは小さなずれで動かない（少し動くたびにモーターが鳴るため）
  const dead = why === '見回り' ? 8 : 4
  if (Math.abs(yaw - now.yaw) < dead && Math.abs(pitch - now.pitch) < dead) return
  await move(s, { yaw, pitch, speed: why === '見回り' ? 100 : 140 })
  lastMove = { t: Date.now(), dx, from: now.yaw, to: yaw }
  if (why !== '見回り') log('顔の方を向いた', why, `${now.yaw},${now.pitch} → ${yaw},${pitch}`, `顔 ${face.join(',')} / ${f.w}x${f.h}`)
}
// 見回りの間合い。顔が見えている間は 起きていれば 3 秒・ひと休み中は 8 秒ごとに確かめて向き直す。
// 見えないときは 8〜15 秒ごとに可愛く動いて探す。暗い（寝ている）ときは動かず、1 分ごとに見るだけ
let nextLook = 0
function patrol(s, awakeNow) {
  if (facing || faceOff || s.utt || ttsOn || turn || existsSync('data/face.pause') || !(awakeNow || sleeper.ringing()) || Date.now() < nextLook) return // data/face.pause を置くと見回りを止める（調べるとき用）
  const dark = lastBright < 45 // 明かりを消した部屋は 30 前後、点いていれば 100〜150
  nextLook = Date.now() + (sleeper.ringing() ? 6000 : faceMiss === 0 ? (awakeNow ? 3000 : 8000) : dark ? 60_000 : rnd(8000, 15000)) // 起こしている間は、前に来た顔をすぐ見つけられるよう 6 秒ごと
  const why = faceMiss >= 2 && !dark ? 'きょろきょろ' : '見回り'
  if (existsSync('data/face.debug')) log('見回り', why, `見えない回数 ${faceMiss}`, `明るさ ${lastBright}`) // data/face.debug を置くと見回りを全部ログに出す（調べるとき用）
  faceUser(why)
}

function awake(s) { return Date.now() < s.openUntil || !!turn || ttsOn || pending.length > 0 }
// 起きている時間が過ぎたら、名前を呼ばれるまで聞き流す。本体は 120 秒なにも届かないと通話が切れたとみなすので、ときどき合図を送る
let tick = 0
setInterval(() => {
  const s = dev
  if (!s) return
  const now = awake(s)
  if (s.wasAwake && !now) { log('ひと休み（名前を呼ばれるまで聞き流す）'); send(s, { type: 'llm', emotion: 'neutral', text: '' }) }
  if (s.wasAwake && !now) s.ledRec = undefined
  s.wasAwake = now
  rec.trim()
  recLed(s)
  if (++tick % 60 === 0) send(s, { type: 'tts', state: 'keepalive' }) // 本体は知らない state を無視する
  // 話している間だけ本人の方を向く（12/15 本人「話しかけた時は動いてほしいけど、しばらく話しかけてなかったら止まってほしい」）
  patrol(s, now)
  ring(s)
}, 1000)

// ---- 目覚まし: 決めた時刻に声をかける。返事があるまで 2 分ごとに 5 回まで ----
const ALARM_FILE = 'data/alarms.json'
let alarms = existsSync(ALARM_FILE) ? JSON.parse(readFileSync(ALARM_FILE, 'utf8')) : []
const saveAlarms = () => writeFileSync(ALARM_FILE, JSON.stringify(alarms, null, 1))
function ring(s) {
  const t = stamp()
  const due = alarms.find(a => a.at <= t)
  if (!due || turn || ttsOn || s.utt) return
  if (due.rang >= 5 || Date.parse(t.replace(' ', 'T')) - Date.parse(due.at.replace(' ', 'T')) > 3600_000 && !due.rang) { alarms = alarms.filter(a => a !== due); saveAlarms(); return log('目覚ましをやめた', due) }
  due.rang = (due.rang ?? 0) + 1
  due.at = new Date(Date.now() + 120_000).toLocaleString('sv').slice(0, 16) + ':00'
  saveAlarms()
  log('目覚まし', due.message, `${due.rang} 回目`)
  note('スタックちゃん（目覚まし）', due.message)
  send(s, { type: 'llm', emotion: 'happy', text: '' })
  s.next = 'open' // 名前なしで返事できるように起きておく
  speak(due.message, epoch, metrics.begin('alarm'))
  speaking = speaking.then(drained).then(() => { if (!turn?.spoke) endTts() })
}
// ---- 寝た・起きたを見て、寝た時刻から起こす（sleep.mjs） ----
// こちらから話しかける（名前なしで返事できるように起きておく）。beep で目覚ましの音を先に鳴らす。volume でその間だけ音量を変える
async function announce(text, emotion = 'happy', { beep, volume } = {}) {
  const s = dev
  if (!s) return
  note(beep ? 'スタックちゃん（目覚まし）' : 'スタックちゃん', text)
  let v0
  if (volume !== undefined) { v0 = await getVolume().catch(() => undefined); await devTool('self.audio_speaker.set_volume', { volume }).catch(() => {}) }
  if (dev !== s) return
  send(s, { type: 'llm', emotion, text: '' })
  s.next = 'open'
  const at = epoch
  if (beep) play(Promise.resolve(BEEP), '', at)
  speak(text, at, metrics.begin('announce'))
  speaking = speaking.then(drained).then(() => {
    if (!turn?.spoke) endTts()
    if (v0 !== undefined) devTool('self.audio_speaker.set_volume', { volume: v0 }).catch(() => {})
  })
}
const isLocal = a => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(a)
const isTail = a => /^(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fd7a:115c:a1e0:)/i.test(String(a).replace(/^::ffff:/, ''))
const viaTail = req => isTail(req.socket.localAddress) && isTail(req.socket.remoteAddress)
const nearby = a => { a = String(a).replace(/^::ffff:/, ''); return isLocal(a) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a) || /^fd7a:115c:a1e0:/i.test(a) } // この PC・家の LAN・Tailscale
const PHONE_KEY = existsSync('data/phone.key') ? readFileSync('data/phone.key', 'utf8').trim() : (() => { const k = randomBytes(12).toString('hex'); writeFileSync('data/phone.key', k); return k })()
const devTool = (name, args) => dev ? mcp(dev, 'tools/call', { name, arguments: args }) : Promise.reject(new Error('本体がつながっていない'))
const deviceStatus = async () => { const d = JSON.parse((await devTool('self.get_device_status', {}))?.content?.[0]?.text ?? '{}'); return { volume: d.audio_speaker?.volume, brightness: d.screen?.brightness } }
const getVolume = async () => (await deviceStatus()).volume
const lights = createLights({ log }) // 部屋の明かり（SwitchBot。data/switchbot.json がなければ何もしない）
const sleeper = createSleep({
  log, note, lights,
  face: () => lastFaceAt, faceSure: () => lastSureFaceAt, talk: () => lastTalkAt, bright: () => lastBright,
  connected: () => !!dev, idle: () => !turn && !ttsOn && !dev?.utt,
  say: announce,
  volume: v => devTool('self.audio_speaker.set_volume', { volume: v }),
  getStatus: deviceStatus,
  screen: b => devTool('self.screen.set_brightness', { brightness: b }).catch(() => {}),
  move: a => devTool('self.robot.set_head_angles', { yaw: -9999, pitch: -9999, ...a }).catch(() => {}),
  led: (r, g, b) => devTool('self.robot.set_led_color', { red: r, green: g, blue: b }).catch(() => {}).then(() => { if (dev) dev.ledRec = undefined }),
})
if (!wakeBench) setInterval(() => sleeper.tick(), 15_000) // 最初の見回りは 15 秒後（立ち上げ直後は本体がまだつながっていないため）
function heardSomeone() { // 鳴っている目覚ましは、本人が何か言ったら止める
  const before = alarms.length
  alarms = alarms.filter(a => !a.rang)
  if (alarms.length !== before) { saveAlarms(); log('目覚ましを止めた（返事があった）') }
}

// ---- HTTP（OTA・写真・道具） ----
const body = req => new Promise((ok, ng) => { const c = []; req.on('data', d => c.push(d)).on('end', () => ok(Buffer.concat(c))).on('error', ng) })
// Node が chunked を展開した後の受信量。写真やヘッダーの内容は残さない。
async function photoBody(req) {
  const start = Date.now()
  log('写真のHTTPヘッダー受信')
  // 本体は応答を 15 秒待って諦める。切断通知まで届かなくても受信待ちを残さない。
  req.setTimeout(20_000, () => req.destroy())
  let bytes = 0, events = 0, last = start, jpegStart = false, jpegEnd = false, prev
  req.on('data', data => {
    bytes += data.length
    events++
    last = Date.now()
    jpegStart ||= (prev === 255 && data[0] === 216) || data.includes(Buffer.from([255, 216]))
    jpegEnd ||= (prev === 255 && data[0] === 217) || data.includes(Buffer.from([255, 217]))
    prev = data.at(-1)
  })
  try { return await body(req) } finally {
    log('写真のHTTP受信', { chunked: req.headers['transfer-encoding'] === 'chunked', complete: req.complete,
      bytes, events, jpegStart, jpegEnd, elapsed_ms: Date.now() - start, idle_ms: Date.now() - last })
  }
}
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
// ケーブルなしの本体の更新。data/firmware/ に stackchan-<版>.bin を置くと、本体が起動したとき（または self.upgrade_firmware で）
// 今より新しい版があればそれを取りに来て書き換える。書き換えたあと 20 秒動けなければ、本体は前の版に戻る
const FW_DIR = 'data/firmware'
const verNum = v => String(v).split('.').map(n => parseInt(n, 10) || 0)
const newer = (a, b) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false }
function latestFirmware() {
  if (!existsSync(FW_DIR)) return null
  const all = readdirSync(FW_DIR).map(f => /^stackchan-(\d+(?:\.\d+)*)\.bin$/.exec(f)).filter(Boolean)
  return all.reduce((best, m) => (!best || newer(m[1], best.version) ? { version: m[1], file: m[0] } : best), null)
}
let measuring = 0
const server = http.createServer(async (req, res) => {
  try {
    const requestedAt = performance.now()
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && ['/diag', '/metrics'].includes(url.pathname)) {
      if (!isLocal(req.socket.remoteAddress) && !viaTail(req)) return json(res, 403, { error: 'forbidden' })
      res.setHeader('Cache-Control', 'no-store')
      return json(res, 200, metrics.read(url.pathname, url.searchParams.get('n')))
    }
    if (url.pathname.startsWith('/xiaozhi/ota')) {
      const raw = (await body(req)).toString()
      let info = {}
      try { info = JSON.parse(raw) } catch {}
      const version = info.application?.version ?? req.headers['ota-version'] ?? '0.0.0'
      log('OTA の問い合わせ', req.socket.remoteAddress, req.headers['device-id'] ?? '', version)
      const here = req.socket.localAddress?.replace(/^::ffff:/, '') || HOST // 本体が届いた PC の住所をそのまま返す
      const fw = latestFirmware()
      const update = fw && newer(fw.version, version)
      if (update) log('本体の更新を渡す', `${version} → ${fw.version}`)
      return json(res, 200, {
        server_time: { timestamp: Date.now(), timezone_offset: 540 },
        firmware: update ? { version: fw.version, url: `http://${here}:${PORT}/firmware/${fw.file}` } : { version, url: '' },
        websocket: { url: `ws://${here}:${PORT}/xiaozhi/v1/`, token: TOKEN, version: 1 },
      })
    }
    if (url.pathname.startsWith('/firmware/')) {
      const file = /^\/firmware\/(stackchan-\d+(?:\.\d+)*\.bin)$/.exec(url.pathname)?.[1]
      if (!file || !existsSync(`${FW_DIR}/${file}`)) return json(res, 404, { error: 'no firmware' })
      log('本体が更新を取りに来た', file)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(`${FW_DIR}/${file}`).size })
      return createReadStream(`${FW_DIR}/${file}`).pipe(res)
    }
    if (url.pathname === '/vision' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { log('写真の認証失敗'); return json(res, 401, { success: false }) }
      const data = await photoBody(req), boundary = /boundary=(.+)$/.exec(req.headers['content-type'] ?? '')?.[1]
      let jpeg, question = ''
      for (const part of boundary ? split(data, Buffer.from(`--${boundary}`)) : []) {
        const h = part.indexOf('\r\n\r\n')
        if (h < 0) continue
        const head = part.subarray(0, h).toString(), content = part.subarray(h + 4, part.length - 2)
        if (/name="question"/.test(head)) question = content.toString()
        else if (/filename=|image\/jpeg/.test(head)) jpeg = content
      }
      if (!jpeg) { log('写真の形式不正', data.length); return json(res, 400, { success: false }) }
      const photo = storePhoto(jpeg, question)
      photoWaiter?.(photo)
      return json(res, 200, { success: true, result: '写真はサーバーで受け取りました' })
    }
    if (url.pathname === '/tool' && req.method === 'POST') {
      const local = isLocal(req.socket.remoteAddress)
      if (!local && !(viaTail(req) && req.headers['x-stackchan-measure'] === '1')) return json(res, 403, { error: 'forbidden' })
      const { name, arguments: args } = JSON.parse((await body(req)).toString())
      if (!local && (name !== 'say' || args?.text !== TEST_TEXT)) return json(res, 403, { error: 'forbidden' })
      if (name === 'measure_reply' && req.headers['x-stackchan-measure'] === '1') {
        // ローカル専用。質問の音は本体に送らず、目覚ましや在席判定も操作しない。
        const s = dev
        const busy = () => !s || dev !== s || turn || pending.length || ttsOn || s.utt || (brain && !brain.fresh && !brain.probe)
        if (measuring || busy()) return json(res, 409, { error: '未接続、会話中、または通常の頭を使用中' })
        measuring++
        try {
          const question = 'スタックちゃん、朝の散歩が気持ちいい理由を、短く二つ教えて。'
          const sample = await synthesize(question, 16000, { speaker: 3, speed: 1.1 })
          const metric = metrics.begin('measure_reply')
          metric.timing.stt = 'whisper'
          const text = await transcribeLocal(sample)
          metrics.mark(metric, 'transcribed_s')
          if (!text.includes('散歩') || busy()) return json(res, 409, { error: '聞き取り失敗または会話中' })
          ask({ text: question, metric }) // 認識の表記ゆれで比較条件を変えない
          return json(res, 202, { metric_id: metric.id })
        } finally { measuring-- }
      }
      if (name === 'voice') { // 声の速さ・話者はサーバー側で変える
        if (args.speed) voice.speed = Math.min(1.6, Math.max(0.8, +args.speed))
        if (args.speaker !== undefined) voice.speaker = +args.speaker
        writeFileSync(VOICE_FILE, JSON.stringify(voice))
        log('声を変えた', voice)
        return json(res, 200, { result: `速さ ${voice.speed}、話者 ${voice.speaker} にした` })
      }
      if (name === 'say') { // ためし用: 本体に読み上げさせる（node から POST /tool {"name":"say","arguments":{"text":"…"}}）
        if (!dev) return json(res, 409, { error: '本体がつながっていない' })
        if (req.headers['x-stackchan-measure'] === '1' && (turn || ttsOn || measuring)) return json(res, 409, { error: '発話中' })
        const at = epoch
        const metric = metrics.begin('say', requestedAt)
        measuring++
        try {
          speak(String(args.text ?? 'テストなのだ'), at, metric)
          speaking = speaking.then(drained).then(() => {
            if (at === epoch && ttsOn && !turn) endTts()
            else if (at === epoch) metrics.finish()
          })
          await speaking
          return json(res, 200, { result: '読み上げた', metric_id: metric.id })
        } finally { measuring-- }
      }
      if (name === 'talk_mode') { // end: この返事で会話を終える。game: 呼ばれたときだけ。normal: ふだんに戻す
        if (args?.mode === 'end') { if (dev) dev.next = 'close' }
        else if (['game', 'normal'].includes(args?.mode)) setGame(args.mode === 'game')
        else return json(res, 400, { error: 'mode は end・game・normal のどれか' })
        return json(res, 200, { result: '変えた' })
      }
      if (name === 'recording') {
        const kind = { save: 'save', stop: 'recStop', start: 'recStart', forget: 'forget' }[args?.action]
        if (!kind) return json(res, 400, { error: 'action は save・stop・start・forget のどれか' })
        return json(res, 200, { result: await recording(kind, args.minutes) })
      }
      if (name === 'sleep') return json(res, 200, { result: sleeper.tool(args ?? {}) }) // 寝る合図・起こす時刻・いまの様子
      if (name === 'alarm') { // 目覚まし（サーバー側で持つ。本体がつながっていなくても入れられる）
        if (args.cancel) { alarms = alarms.filter(a => !a.at.includes(args.cancel) &&!a.message.includes(args.cancel)); saveAlarms() }
        else if (args.time || args.in_minutes) {
          let at
          if (args.in_minutes) at = new Date(Date.now() + args.in_minutes * 60_000)
          else {
            const [h, m] = String(args.time).split(':').map(Number)
            at = new Date(); at.setHours(h, m || 0, 0, 0)
            if (args.date) { const [y, mo, d] = String(args.date).split('-').map(Number); at.setFullYear(y, mo - 1, d) }
            else if (at <= new Date()) at.setDate(at.getDate() + 1)
          }
          if (isNaN(at)) return json(res, 400, { error: '時刻が読めない' })
          const alarm = { at: at.toLocaleString('sv').slice(0, 16) + ':00', message: args.message || '時間だよ' }
          alarms.push(alarm); alarms.sort((a, b) => a.at < b.at ? -1 : 1); saveAlarms()
          log('目覚ましを入れた', alarm)
        }
        return json(res, 200, { result: alarms.length ? `入っている目覚まし: ${alarms.map(a => `${a.at.slice(0, 16)}「${a.message}」`).join('、')}` : '目覚ましは入っていない' })
      }
      if (!dev) return json(res, 503, { error: 'スタックちゃんの本体がいまつながっていません' })
      log('道具', name, args)
      if (name === 'self.camera.take_photo' || name === 'self.camera.glance') { // glance は音も画面表示もなく撮る
        const p = await takePhoto(name === 'self.camera.glance' ? GLANCE : args.question ?? '').catch(e => ({ error: e.message }))
        return json(res, p?.image ? 200 : 500, p?.image ? p : { error: p?.error ?? '写真が届かなかった' })
      }
      if (name === 'self.robot.set_head_angles' && args) args.speed = Math.min(args.speed ?? 120, HEAD_MAX) // Claude の首振りもゆっくり
      const result = await mcp(dev, 'tools/call', { name, arguments: args })
      const text = result?.content?.map(c => c.text).join('\n') ?? result
      return json(res, result?.isError ? 500 : 200, result?.isError ? { error: text } : { result: text })
    }
    // 眠りのページとスマホから。この PC・家の LAN・Tailscale からだけ受け、PC の外からは data/phone.key の合言葉（?k=）が要る
    if (url.pathname === '/phone' || url.pathname.startsWith('/sleep')) {
      const from = req.socket.remoteAddress
      if (!nearby(from) || !isLocal(from) && url.searchParams.get('k') !== PHONE_KEY) return json(res, 403, { error: 'forbidden' })
      if (url.pathname === '/phone') return json(res, 200, { result: sleeper.phone(url.searchParams.get('e')) }) // iPhone のショートカットから e=home|away|bed
      if (url.pathname === '/sleep') return json(res, 200, { status: sleeper.status(), state: sleeper.state(), // 調べるとき用
        desk: { face: lastFaceAt, talk: lastTalkAt, bright: lastBright } }) // presence.py が「PC前か・部屋が暗いか」を見る（ミリ秒）
      if (url.pathname === '/sleep/view') {
        const ts = Object.values(networkInterfaces()).flat().find(a => a.family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address))?.address
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return res.end(sleepPage(sleeper.view(), { key: PHONE_KEY, local: isLocal(from), base: ts && `http://${ts}:${PORT}` }))
      }
      if (url.pathname === '/sleep/do' && req.method === 'POST') {
        const a = JSON.parse((await body(req)).toString() || '{}')
        if (a.action === 'bed') return json(res, 200, { result: sleeper.tool({ bed: true }) })
        if (a.action === 'wake_by') return json(res, 200, { result: sleeper.tool({ wake_by: String(a.wake_by ?? '') }) })
        if (a.action === 'test') return json(res, 200, { result: dev ? await sleeper.test() : '本体がつながっていない' })
        if (a.action === 'light_on') return json(res, 200, { result: await lights.on(100, 4000) ? 'つけた' : lights.status() })
        if (a.action === 'light_off') return json(res, 200, { result: await lights.off() ? '消した' : lights.status() })
        return json(res, 400, { error: 'action が分からない' })
      }
    }
    if (url.pathname === '/health') return json(res, 200, { ok: true, connected: !!dev, host: HOST, speaking: ttsOn, thinking: !!turn, open: !!dev && accepts(dev), game, recording: rec.active(), recorded_s: rec.seconds() })
    if (url.pathname === '/wifi') { // 本体に Wi-Fi を Bluetooth で渡すページ。Web Bluetooth は localhost なら使える
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(readFileSync(new URL('./tools/wifi-setup.html', import.meta.url)))
    }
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
// 本体の HTTP は接続してもヘッダーが届かない場合がある。TCP の受信バイト数だけで区別する。
server.on('connection', socket => {
  if (!photoWaiter || socket.remoteAddress !== dev?.address) return
  const start = Date.now()
  const report = stage => log('撮影中のTCP', stage, { elapsed_ms: Date.now() - start,
    received: socket.bytesRead, sent: socket.bytesWritten })
  report('接続')
  const timer = setTimeout(() => report('応答待ち'), 10_000)
  socket.once('close', () => { clearTimeout(timer); report('切断') })
})
server.on('upgrade', (req, sock, head) => {
  const url = new URL(req.url, 'http://x')
  if (!url.pathname.startsWith('/xiaozhi/v1')) return sock.destroy()
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { log('合言葉が違う接続を断った', req.socket.remoteAddress); sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return }
  wss.handleUpgrade(req, sock, head, ws => session(ws, req))
})
if (wakeBench) server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }))
else server.listen(PORT, '0.0.0.0', () => log(`待ち受け開始 http://${NAME}:${PORT}/xiaozhi/ota/（${HOST}）`))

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
if (!wakeBench) mdns.bind(5353, () => {
  for (const a of Object.values(networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) try { mdns.addMembership('224.0.0.251', a.address) } catch {}
})

// ---- VOICEVOX が止まっていたら起こす（通話の Claude と同じエンジンを共有） ----
async function voicevoxUp() {
  try { if ((await fetch(VOICEVOX + '/version', { signal: AbortSignal.timeout(3000) })).ok) return } catch {}
  log('VOICEVOX を起動する')
  spawn(VOICEVOX_EXE, ['--use_gpu', '--host', '127.0.0.1', '--port', '50021'], { detached: true, windowsHide: true, stdio: 'ignore' }).on('error', e => log('VOICEVOX', e.message)).unref()
}
if (!wakeBench) voicevoxUp()
