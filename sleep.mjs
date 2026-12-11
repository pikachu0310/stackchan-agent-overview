// 本人がいまどこにいるか（PC・VR・部屋・出かけている・寝ている）を見て、寝た時刻から起こす。寝たら部屋を暗くする。
// 本人の原文（12/7）:「寝た時間をトラッキングして適切な時間に起こす目覚ましをして欲しい。実際にベッドから出るまでは目覚ましが止まらない」
// 「寝た時間から十分な時間がたっていて、でも生活習慣が崩壊しすぎないように昼には起こす」
// 「寝るときは電気を消したいし、…自分が寝落ちしてたら勝手に部屋を暗くするみたいなことも将来的にはしたい。昼寝はしないので、昼寝だと思ったらそれは普通に寝ている扱いで良い」
// 決めたこと（12/7 本人の答え）: 寝ついてから 7.5 時間・いちばん遅くて 12:00・朝に予定がある日は予定の 1 時間前（オンラインは 30 分前）。
// スタックちゃんは PC の机にあってベッドから届かないので、「PC をさわる」か「スタックちゃんの前で顔を見せる」をベッドから出たとみなす。
//
// 手がかり:
// - PC: 本人の状態の見張り（noctiluca の presence.py の now.json）の「本人が手で触った最後の時刻」。3 分さわらないと離れた。
//   AI（windows-mcp・Codex・キーを送るスクリプト）が送った操作は数えない（12/11 07:56、AI のキー操作で目覚ましが止まった）。
//   now.json が 2 分より古いときだけ ActivityWatch の afk に戻る（こちらは AI の操作も本人と数えてしまう）
// - VR: 同じ now.json の vr（VRChat を VR で動かしている・SteamVR・Virtual Desktop がつながっている）。寝てはいない。
//   「おやすみ」と言えば VR のままでも寝たとみなす。デスクトップの VRChat（AI のワールドの試験など）は VR に数えない
// - 部屋: スタックちゃんのカメラで顔が見えた・名前を呼んで話した時刻（server.mjs から受け取る）
// - 暗さ: カメラの明るさ（明かりを消した部屋は 30 前後）
// - スマホ: iPhone のショートカットから /phone?e=home|away|bed（家に着いた・家を出た・睡眠モードになった）。なくても動く
// - 予定: PC から長く離れたとき、出かける予定の途中なら出かけているとみなす（Google カレンダー）
//
// 寝た時刻 = PC から離れた時刻・最後に顔が見えた時刻・最後に話した時刻・「おやすみ」の時刻のうち、いちばん遅いもの。
// - 「おやすみ」（声かスマホの睡眠モード）のあと 15 分なにもなければ、寝た。
// - 言わずに 30 分なにもなく、部屋が暗ければ、寝た。
// - 言わずに 30 分なにもなく、明かりがついていれば、小さな声で「寝ちゃったのだ？」と聞く（明かりは少し暗くする）。
//   3 分のうちに返事・顔・PC がなければ、明かりをつけたまま寝た（寝落ち）とみなして明かりを消す。返事があれば明かりを戻し、次に聞くのは 1 時間あと。
// 時間帯では分けない（昼に寝ても、普通の眠りとして数えて起こす）。
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

export const RULES = { sleepH: 7.5, minH: 4.5, noon: 12, lead: 60, leadOnline: 30 }
const MIN = 60_000, H = 3600_000
const ASLEEP_AFTER = 30 * MIN, ASLEEP_AFTER_SAID = 15 * MIN
const ASK_WAIT = 3 * MIN, ASK_AGAIN = 60 * MIN
const UP_AFTER = 20 * MIN // 寝ている途中で PC に戻っても、20 分続けて使っていなければ（トイレなど）同じ眠りの続きとみなす
const NOT_SLEEP = 90 * MIN // それより短く PC に戻ったら、寝ていなかった（離席）とみなす
const NOT_SLEEP_UNSURE = 3 * H // 「おやすみ」もスマホの「家にいる」もないまま寝たとみなしたときは、3 時間より短ければ出かけていたとみなす
const RING_EVERY = 45_000, RING_MAX = 120 * MIN, RING_MAX_UNSURE = 45 * MIN, RING_MAX_AGAIN = 20 * MIN
const SUNRISE = 15 * MIN // 起こす 15 分前から明かりを少しずつ明るくする
const WATCH = 30 * MIN, WATCH_AFK = 20 * MIN // 起きてから 30 分のうちに、20 分 PC にも顔にも声にも戻らなければ二度寝とみなして起こし直す
const DARK = 45
const AWAKE_MIN = 4 * H // 起きてから 4 時間は、「おやすみ」と言わない限り寝たとみなさない（朝に部屋を出たのを二度寝と取らない）
const FILE = 'data/sleep.json', LOG = 'data/sleep.jsonl', PRESENCE = 'data/presence.log'

const pad = n => String(n).padStart(2, '0')
const fmt = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}` }
const hm = t => { const d = new Date(t); return `${d.getHours()}時${d.getMinutes() ? `${d.getMinutes()}分` : ''}` }
const dur = ms => { const m = Math.round(ms / MIN); return `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}` }
const iso = t => new Date(t).toLocaleString('sv').slice(0, 16)
function noonAfter(t) { const d = new Date(t); d.setHours(RULES.noon, 0, 0, 0); if (d.getTime() <= t) d.setDate(d.getDate() + 1); return d.getTime() }
function clockAfter(t, hhmm) { const [h, m] = hhmm.split(':').map(Number); const d = new Date(t); d.setHours(h, m || 0, 0, 0); if (d.getTime() <= t) d.setDate(d.getDate() + 1); return d.getTime() }

// 起こす時刻: 寝てから 7.5 時間・昼の 12 時（ただし寝てから 4.5 時間はおく）・予定の前・本人が言った時刻 のうち、いちばん早いもの
export function wakeTime(onset, event, wakeBy) {
  const noon = noonAfter(onset), floor = onset + RULES.minH * H
  const c = [{ at: onset + RULES.sleepH * H, why: `寝てから${RULES.sleepH}時間` }, { at: Math.max(noon, floor), why: noon >= floor ? `昼の${RULES.noon}時` : `昼の${RULES.noon}時を過ぎたが、寝てから${RULES.minH}時間はおいた` }]
  if (event?.start) c.push({ at: event.start - (event.online ? RULES.leadOnline : RULES.lead) * MIN, why: `${hm(event.start)}の「${event.title}」の前` })
  if (wakeBy) c.push({ at: clockAfter(onset, wakeBy), why: `${wakeBy}までにと言われた` })
  return c.reduce((a, b) => (b.at < a.at ? b : a))
}

// 本人の状態の見張り（presence.py）の最新。2 分より古いか読めなければ null
const PRESENCE_NOW = 'C:/Users/pikac/.noctiluca/presence/now.json'
function readPresence() {
  try {
    const p = JSON.parse(readFileSync(PRESENCE_NOW, 'utf8'))
    return p?.pc && Date.now() - Date.parse(p.at) < 120e3 ? p : null
  } catch { return null }
}

// PC から離れているか。{ afk, since }（afk なら最後にさわった時刻、そうでなければ戻ってきた時刻）か、読めなければ null
let awBucket
async function readAfk() {
  const p = readPresence()
  if (p?.pc.human_last) {
    const last = p.pc.human_last * 1000, afk = Date.now() - last >= 3 * MIN
    return { afk, since: afk ? last : (p.pc.streak_start ?? p.pc.human_last) * 1000 }
  }
  try {
    awBucket ??= Object.keys(await (await fetch('http://127.0.0.1:5600/api/0/buckets/', { signal: AbortSignal.timeout(3000) })).json()).find(k => k.startsWith('aw-watcher-afk_'))
    if (!awBucket) return null
    const [e] = await (await fetch(`http://127.0.0.1:5600/api/0/buckets/${awBucket}/events?limit=1`, { signal: AbortSignal.timeout(3000) })).json()
    return e ? { afk: e.data.status === 'afk', since: Date.parse(e.timestamp) } : null
  } catch { awBucket = undefined; return null }
}
const readVr = () => typeof readPresence()?.vr === 'boolean' ? Promise.resolve(readPresence().vr) : new Promise(ok => execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => ok(!err && /"(VRChat|vrserver)\.exe"/i.test(out))))

// Google カレンダーは claude -p にコネクタで読ませる（15 秒ほど）。答えの JSON 1 行か、読めなければ undefined
function askCalendar(prompt, key) {
  return new Promise(ok => {
    const p = spawn('claude', ['-p', '--model', 'claude-haiku-5-5', '--tools', '', '--allowedTools', 'mcp__claude_ai_Google_Calendar__list_events,mcp__claude_ai_Google_Calendar__list_calendars', '--no-session-persistence', prompt], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const t = setTimeout(() => p.kill(), 180_000)
    p.stdout.on('data', d => { out += d })
    p.on('close', () => { clearTimeout(t); try { ok(JSON.parse(out.match(new RegExp(`\\{[^{}]*"${key}"[^{}]*\\}`))?.[0])) } catch { ok(undefined) } })
  })
}
const at9 = s => Date.parse(s + ':00+09:00')
// 朝の予定。{ start, title, online } か { start: null }、読めなければ undefined
export async function readEvent(from, to) {
  const j = await askCalendar(`Google カレンダーの全カレンダー（祝日は除く）から、${iso(from)}〜${iso(to)}（日本時間）に始まる予定を調べ、時刻のある予定（終日の予定は除く）のうち最初のものを1つだけ、次の JSON 1行だけで答えて。説明は書かない。{"start":"YYYY-MM-DDTHH:MM","title":"…","online":true/false} 予定がなければ {"start":null}。online は場所がオンライン・URL・Zoom・Meet 等なら true。`, 'start')
  if (!j) return undefined
  return j.start ? { start: at9(j.start), title: String(j.title ?? '予定'), online: !!j.online } : { start: null }
}
// いま出かける予定の途中か。{ title, end } か { title: null }、読めなければ undefined
export async function readBusy(at) {
  const j = await askCalendar(`Google カレンダーの全カレンダー（祝日は除く）で、${iso(at)}（日本時間）に進行中の、時刻のある予定（終日の予定は除く）を調べて。そのうち、場所に建物・住所・大学・駅・店など物理的な場所が書かれていて、オンライン（URL・Zoom・Meet・Discord 等）でない予定があれば {"title":"…","end":"YYYY-MM-DDTHH:MM"}、なければ {"title":null} の JSON 1行だけで答えて。説明は書かない。`, 'title')
  if (!j) return undefined
  return j.title ? { title: String(j.title), end: j.end ? at9(j.end) : at + H } : { title: null }
}

// api: { log, note, now, face(), faceSure(), talk(), bright(), connected(), idle(), say(text, emotion, { beep, volume }),
//        volume(v)→Promise, getStatus()→Promise<{volume, brightness}>, screen(b), move(a), led(r,g,b), lights?, afk?, vr?, event?, busy? }
export function createSleep(api) {
  const now = api.now ?? Date.now
  const afkOf = api.afk ?? readAfk, vrOf = api.vr ?? readVr, eventOf = api.event ?? readEvent, busyOf = api.busy ?? readBusy
  const lights = api.lights ?? { ok: () => false, status: () => '未設定' }
  let st = { sleep: null, bed: 0, wakeBy: '', lastUp: 0, phone: null, ask: null, saidAwake: 0, watch: null }
  try { if (existsSync(FILE)) st = { ...st, ...JSON.parse(readFileSync(FILE, 'utf8')) } } catch {}
  const save = () => { try { writeFileSync(FILE, JSON.stringify(st, null, 1)) } catch {} }
  let presence = '', vr = false, vrAt = 0, afk = null, lastRing = 0, ringN = 0, fetching = false, busy = null
  const homeSure = () => st.phone?.e === 'home' // スマホが「家に着いた」と言ったまま（家にいるのが確か）

  function setPresence(p) {
    if (p === presence) return
    presence = p
    try { appendFileSync(PRESENCE, `${new Date(now()).toLocaleString('sv').slice(0, 16)} ${p}\n`) } catch {}
  }

  // ---- 寝る合図（声の「おやすみ」・スマホの睡眠モード）。明かりは少し暗くして、1 分後に消す ----
  function goToBed(from) {
    st.bed = now(); st.ask = null; st.watch = null; save()
    api.log('寝る合図', from)
    if (lights.ok()) (async () => {
      const l = await lights.state().catch(() => null)
      if (l?.power === 'off') return
      if (l) await lights.on(Math.min(l.brightness ?? 10, 10), 2700)
      setTimeout(() => { if (st.bed || st.sleep) lights.off() }, 60_000)
    })()
  }

  function startSleep(onset, by, sure) {
    const w = wakeTime(onset, null, st.wakeBy)
    st.sleep = { onset, by, sure: !!sure, detected: now(), event: undefined, wakeAt: w.at, why: w.why }
    st.bed = 0; st.ask = null; st.watch = null
    save()
    api.log('寝たとみなした', fmt(onset), by, sure ? '' : '（確かでない）', `起こすのは ${fmt(w.at)}（${w.why}）`)
    fetchEvent()
  }
  async function fetchEvent() {
    const s = st.sleep
    if (!s || fetching || s.event !== undefined) return
    fetching = true
    const until = new Date(noonAfter(s.onset)); until.setHours(RULES.noon + 1) // 13 時までに始まる予定（12 時の上限より 1 時間あと）
    const e = await eventOf(now(), until.getTime()).catch(() => undefined)
    fetching = false
    if (st.sleep !== s) return
    if (e === undefined) { s.eventTries = (s.eventTries ?? 0) + 1; if (s.eventTries < 3) setTimeout(fetchEvent, 10 * MIN); api.log('朝の予定を読めなかった', s.eventTries); return }
    s.event = e.start ? e : null
    const w = wakeTime(s.onset, s.event, st.wakeBy)
    s.wakeAt = w.at; s.why = w.why
    save()
    api.log('朝の予定', e.start ? `${fmt(e.start)} ${e.title}${e.online ? '（オンライン）' : ''}` : 'なし', `起こすのは ${fmt(s.wakeAt)}（${s.why}）`)
  }

  const NOT_SLEEPS = ['離席', '出かけていた']
  function endSleep(how) {
    const s = st.sleep
    if (!s) return
    const notSleep = NOT_SLEEPS.includes(how)
    const up = s.upAt && (notSleep || how === '自分で起きた') ? s.upAt : now()
    const rec = { onset: new Date(s.onset).toLocaleString('sv'), up: new Date(up).toLocaleString('sv'), hours: +((up - s.onset) / H).toFixed(2), how, by: s.by, sure: s.sure, wakeAt: new Date(s.wakeAt).toLocaleString('sv'), why: s.why, ringFrom: s.ringFrom ? new Date(s.ringFrom).toLocaleString('sv') : null, again: s.again || undefined, event: s.event?.start ? { start: new Date(s.event.start).toLocaleString('sv'), title: s.event.title } : null }
    if (!notSleep) try { appendFileSync(LOG, JSON.stringify(rec) + '\n') } catch {}
    api.log(notSleep ? `寝ていなかった（${how}）` : '起きた', how, `${fmt(s.onset)} → ${fmt(up)}（${dur(up - s.onset)}）`)
    if (!notSleep) api.note('スタックちゃん（睡眠）', `${fmt(s.onset)} に寝て ${fmt(up)} に起きた（${dur(up - s.onset)}、${how}）`)
    const lastUp0 = st.lastUp
    st.sleep = null; st.wakeBy = ''
    if (!notSleep) st.lastUp = up
    // 鳴らして起きたあとは 30 分、二度寝を見張る（すぐ出かける予定があるときは見張らない）
    const outSoon = s.event?.start && !s.event.online && s.event.start - up < 3 * H
    if (s.ringFrom && (how === 'PC をさわった' || how === 'スタックちゃんの前に来た') && !outSoon) st.watch = { from: up, until: up + WATCH, rec, sleep: { ...s }, lastUp0 }
    save()
    if (s.ringFrom) stopRing(how, up - s.onset, s)
  }

  // ---- 鳴らす ----
  async function ring() {
    const s = st.sleep
    if (!s.ringFrom) {
      s.ringFrom = now(); ringN = 0; save()
      api.log('起こし始めた', s.why)
      const d = await api.getStatus().catch(() => ({})) // 元の音量と画面の明るさは眠りの記録に残す（途中でサーバーを立ち上げ直しても戻せるように）
      s.volume0 ??= d.volume; s.screen0 ??= d.brightness; save()
      if (lights.ok()) lights.on(100, 5000)
    }
    const max = s.again ? RING_MAX_AGAIN : s.sure ? RING_MAX : RING_MAX_UNSURE
    if (now() - s.ringFrom > max) { api.log(`起こすのをやめた（${dur(max)}たっても PC にも顔にも反応がない）`); return endSleep('起きなかった') }
    if (now() - lastRing < RING_EVERY || !api.connected() || !api.idle()) return
    lastRing = now()
    ringN++
    await api.volume(Math.min(100, Math.max(s.volume0 ?? 70, 60) + (ringN - 1) * 10)).catch(() => {})
    api.screen(100); api.led(168, 140, 100) // 暗い部屋でもカメラに顔が写るように、画面と LED で前を照らす
    const ev = s.event?.start && s.event.start > now() ? `${hm(s.event.start)}から「${s.event.title}」があるのだ。` : ''
    const slept = `${dur(now() - s.onset)}寝たのだ。`
    const pick = a => a[Math.floor(Math.random() * a.length)]
    const line = s.again
      ? pick([`二度寝はだめなのだ！起きるのだ！`, `また寝てるのだ？ボクの前まで来るのだ！`, `起きたはずなのだ！もう一回、顔を見せるのだ！`])
      : ringN === 1
        ? `おはようなのだ。${hm(now())}なのだ。${slept}${ev}そろそろ起きるのだ。`
        : ringN < 4
          ? pick([`${hm(now())}なのだ。起きるのだ〜。${ev}`, `朝なのだ。${slept}もう十分なのだ。`, `起きる時間なのだ。ベッドから出て、ボクの前まで来るのだ。`])
          : pick([`まだ寝てるのだ？ボクの前で顔を見せるか、PC をさわるまで止まらないのだ。`, `起きるのだ！起きるのだ！${ev}`, `${hm(now())}なのだ！もう起きる時間なのだ！`, `ベッドから出るのだ〜！ボクはここで待ってるのだ！`])
    api.say(line, ringN < 4 && !s.again ? 'happy' : 'angry', { beep: true })
    // 首を元気に振る（起きたら PC かスタックちゃんのところへ来るので、そのとき顔を見つけられるように正面へ戻す）
    api.move({ pitch: 45, speed: 500 }); setTimeout(() => api.move({ pitch: 15, speed: 500 }), 500); setTimeout(() => api.move({ yaw: 0, pitch: 25, speed: 300 }), 1100)
  }
  function stopRing(how, slept, s) {
    const ev = s.event?.start && s.event.start > now() ? `${hm(s.event.start)}から「${s.event.title}」なのだ。` : ''
    if (!['起きなかった', ...NOT_SLEEPS].includes(how)) api.say(s.again ? `今度こそおはようなのだ！${ev}` : `おはようなのだ！${dur(slept)}寝たのだ。${ev}今日もがんばるのだ。${st.watch ? '二度寝したら、また起こすのだ。' : ''}`, 'happy')
    api.led(0, 0, 0)
    if (s.screen0 !== undefined) api.screen(s.screen0)
    if (s.volume0 !== undefined) setTimeout(() => api.volume(s.volume0).catch(() => {}), 15_000)
  }
  async function againSleep() {
    const w = st.watch
    st.watch = null
    // さっき残した「起きた」の記録を取り消して、同じ眠りの続きとして起こし直す
    try {
      const lines = readFileSync(LOG, 'utf8').trimEnd().split('\n')
      if (JSON.parse(lines.at(-1)).onset === w.rec.onset) writeFileSync(LOG, lines.slice(0, -1).map(l => l + '\n').join(''))
    } catch {}
    st.lastUp = w.lastUp0
    st.sleep = { ...w.sleep, again: true, ringFrom: undefined, upAt: undefined } // ring() をすぐ呼ぶので、起こす時刻（wakeAt）は元のまま残す
    save()
    api.log('二度寝とみなした', `${fmt(w.from)} に起きてから ${dur(now() - w.from)}、PC にも顔にも声にも戻らない`)
    await ring()
  }

  // ---- 明かりがついたまま静かになった。小さな声で聞く ----
  async function askAsleep(onset) {
    st.ask = { onset, at: now() }; save()
    api.log('寝たか聞いた', `${fmt(onset)} から PC にも顔にも声にも反応がなく、明かりがついている`)
    if (lights.ok()) {
      const l = await lights.state().catch(() => null)
      if (l?.power === 'on' && st.ask) { st.ask.light = { brightness: l.brightness, kelvin: l.colorTemperature }; save(); lights.on(Math.min(30, l.brightness ?? 30), 2700) }
    }
    api.say(`寝ちゃったのだ？起きてたら、名前を呼んでほしいのだ。${st.ask?.light ? '返事がなかったら、電気を消すのだ。' : ''}`, 'sleepy', { volume: 40 })
  }
  function answered() {
    const a = st.ask
    st.ask = null; st.saidAwake = now(); save()
    api.log('起きていた', '次に聞くのは 1 時間あと')
    if (a.light && lights.ok()) lights.on(a.light.brightness ?? 100, a.light.kelvin)
  }

  // ---- スマホ（iPhone のショートカット）から ----
  function phone(e) {
    if (!['home', 'away', 'bed'].includes(e)) return 'e は home・away・bed のどれか'
    st.phone = { e, at: now() }; save()
    api.log('スマホ', { home: '家に着いた', away: '家を出た', bed: '睡眠モードになった' }[e])
    const s = st.sleep
    if (e === 'bed') goToBed('スマホの睡眠モード')
    if (e === 'away') {
      st.ask = null; st.watch = null; st.bed = 0; save()
      if (s) endSleep(s.sure && now() - s.onset > NOT_SLEEP ? '家を出た' : '出かけていた')
    }
    if (e === 'home' && s && !s.sure) endSleep('出かけていた') // 寝たとみなしていたのは、出かけていたから
    return '受け取った'
  }

  // ---- 1 回分の見回り（server.mjs が 15 秒ごとに呼ぶ） ----
  let ticking = false
  async function tick() {
    if (ticking) return
    ticking = true
    try {
      const t = now()
      afk = await afkOf()
      if (t - vrAt > MIN) { vr = await vrOf(); vrAt = t }
      const face = api.face(), talk = api.talk()
      const s = st.sleep
      if (!afk) return setPresence('不明（ActivityWatch が読めない）')
      if (st.bed && t - st.bed > 3 * H) { st.bed = 0; save() } // 「おやすみ」から 3 時間たっても寝なかった
      const away = st.phone?.e === 'away'

      if (s) {
        if (s.ringFrom) { // 鳴っている。PC をさわったか、スタックちゃんの前で顔がはっきり見えたら止める
          setPresence('寝ている（起こしている）')
          if (!afk.afk) return endSleep('PC をさわった')
          if (api.faceSure() > s.ringFrom) return endSleep('スタックちゃんの前に来た')
          return await ring()
        }
        if (!afk.afk) { // 寝ている途中で PC に戻った
          s.upAt ??= afk.since; save()
          setPresence('PC')
          if (s.upAt - s.onset < (s.sure ? NOT_SLEEP : NOT_SLEEP_UNSURE) && t - s.upAt > 3 * MIN) return endSleep(s.sure ? '離席' : '出かけていた')
          if (t - s.upAt > UP_AFTER) return endSleep('自分で起きた')
          return
        }
        if (s.upAt) { delete s.upAt; save() } // また離れた。同じ眠りの続き
        setPresence('寝ている')
        if (s.event === undefined) fetchEvent()
        if (lights.ok() && !s.sunrise && t >= s.wakeAt - SUNRISE && t < s.wakeAt) { s.sunrise = true; save(); api.log('明かりを少しずつ明るくする'); lights.sunrise(s.wakeAt - t) }
        if (t >= s.wakeAt) return await ring()
        return
      }

      // 起きて 30 分は二度寝を見張る
      if (st.watch) {
        if (t > st.watch.until || away) { st.watch = null; save() }
        else if (afk.afk && !vr && t - Math.max(afk.since, face, talk, st.watch.from) >= WATCH_AFK) return await againSleep()
      }

      // 寝ていない。いまの居場所
      if (!afk.afk) setPresence('PC')
      else if (vr) setPresence('VR')
      else if (st.ask) setPresence('寝たか聞いている')
      else if (t - Math.max(face, talk) < 10 * MIN) setPresence('部屋にいる')
      else if (away) setPresence('出かけている（スマホ）')
      else if (busy?.title && t < busy.end) setPresence(`出かけている（予定「${busy.title}」）`)
      else setPresence('離れている')

      // 寝たか
      let onset = Math.max(afk.since, face, talk, st.bed)
      if (st.ask) { // 聞いた返事を待っている
        if (!afk.afk || vr || onset > st.ask.at) return answered()
        if (t - st.ask.at >= ASK_WAIT) {
          const a = st.ask
          startSleep(a.onset, '明かりがついたまま寝た（聞いても返事がなかった）', homeSure())
          if (lights.ok() && a.light) { api.log('明かりを消した（寝落ち）'); lights.off() }
        }
        return
      }
      if (!afk.afk || away || (vr && !st.bed)) return
      if (onset <= st.lastUp) return // 起きたあと、まだ PC にも顔にも声にも戻っていない（同じ離れている間を二度数えない）
      if (st.bed) { if (t - onset >= ASLEEP_AFTER_SAID) startSleep(onset, '「おやすみ」と言った', true); return }
      if (onset - st.lastUp <= AWAKE_MIN) return
      const wait = t - st.saidAwake < 2 * H ? ASK_AGAIN : ASLEEP_AFTER
      if (t - onset < wait) return
      // 出かける予定の途中なら、出かけている（予定が終わってから数える）
      if (busy?.onset !== onset) {
        busy = { onset }
        const b = await busyOf(t).catch(() => undefined)
        busy.title = b?.title ?? null; busy.end = b?.end ?? 0
        if (b?.title) api.log('出かけているとみなした', `予定「${b.title}」〜${fmt(busy.end)}`)
      }
      if (busy.title) { onset = Math.max(onset, busy.end); if (t - onset < wait) return }
      if (api.bright() < DARK) return startSleep(onset, '暗い部屋で PC から離れた', homeSure())
      return await askAsleep(onset)
    } catch (e) { api.log('睡眠の見回り', e.message) } finally { ticking = false }
  }

  // ---- 頭（Claude）からの道具 ----
  function tool({ bed, wake_by } = {}) {
    const out = []
    if (bed) { goToBed('声で「おやすみ」'); out.push(`寝る合図を受け取った。PC から離れて 15 分静かなら、そこから寝たとみなす${lights.ok() ? '。明かりは少し暗くして 1 分後に消す' : ''}`) }
    if (wake_by) {
      if (!/^\d{1,2}:\d{2}$/.test(wake_by)) return '時刻は "07:30" の形で'
      st.wakeBy = wake_by
      if (st.sleep) { const w = wakeTime(st.sleep.onset, st.sleep.event, wake_by); st.sleep.wakeAt = w.at; st.sleep.why = w.why }
      save(); out.push(`次に寝たときは ${wake_by} までに起こす（ほかの条件の方が早ければそちら）`)
    }
    out.push(status())
    return out.join('\n')
  }
  function status() {
    const t = now(), s = st.sleep, lines = [`いま: ${presence || '調べ中'}`]
    if (s) lines.push(`${fmt(s.onset)} に寝た（${s.by}）。起こすのは ${fmt(s.wakeAt)}（${s.why}）${s.ringFrom ? '。いま起こしている' : ''}`)
    else lines.push(`次に寝たら: 寝てから${RULES.sleepH}時間・昼${RULES.noon}時（寝てから${RULES.minH}時間はおく）・朝の予定の1時間前（オンラインは30分前）${st.wakeBy ? `・${st.wakeBy}` : ''} のうち早い時刻に起こす。PC をさわるか、ボクの前で顔を見せるまで止まらない`)
    const recs = history(7)
    if (recs.length) lines.push('最近の眠り: ' + recs.map(r => `${r.onset.slice(5, 16)}→${r.up.slice(11, 16)}（${r.hours}時間、${r.how}）`).join('、'))
    if (s && t < s.wakeAt) lines.push(`起こすまであと ${dur(s.wakeAt - t)}`)
    return lines.join('\n')
  }
  function history(n) { try { return readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).slice(-n).map(l => JSON.parse(l)) } catch { return [] } }
  // ためしに 1 回だけ鳴らす（状態は変えない）
  async function test() {
    const d = await api.getStatus().catch(() => ({}))
    api.screen(100); api.led(168, 140, 100)
    api.say('ためしに鳴らすのだ。朝はこの音と声で、だんだん大きくして起こすのだ。', 'happy', { beep: true })
    setTimeout(() => { api.led(0, 0, 0); if (d.brightness !== undefined) api.screen(d.brightness) }, 10_000)
    return 'ためしに鳴らした'
  }
  // 状態のページ用
  function view() {
    const t = now(), s = st.sleep
    return {
      now: t, presence, sleep: s, bed: st.bed, wakeBy: st.wakeBy, ask: st.ask, watch: st.watch && { until: st.watch.until }, phone: st.phone, lastUp: st.lastUp,
      afk, vr, bright: api.bright(), face: api.face(), talk: api.talk(), connected: api.connected(), lights: lights.status(),
      next: s ? null : wakeTime(t, null, st.wakeBy), history: history(30), rules: RULES,
    }
  }

  return { tick, tool, phone, test, status, view, ringing: () => !!st.sleep?.ringFrom, presence: () => presence, state: () => st }
}
