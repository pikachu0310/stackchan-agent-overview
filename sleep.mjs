// 本人がいまどこにいるか（PC・VR・部屋・離れている・寝ている）を見て、寝た時刻から起こす（12/7 本人の頼み）。
// 本人の原文:「寝た時間をトラッキングして適切な時間に起こす目覚ましをして欲しい。実際にベッドから出るまでは目覚ましが止まらない」
// 「寝た時間から十分な時間がたっていて、でも生活習慣が崩壊しすぎないように昼には起こす」
// 決めたこと（12/7 本人の答え）: 寝ついてから 7.5 時間・いちばん遅くて 12:00・朝に予定がある日は予定の 1 時間前（オンラインは 30 分前）。
// スタックちゃんは PC の机にあってベッドから届かないので、「PC をさわる」か「スタックちゃんの前で顔を見せる」をベッドから出たとみなす。
//
// 手がかり:
// - PC: ActivityWatch の afk（キーボード・マウスを 3 分さわらないと afk）。afk の始まり = 最後にさわった時刻
// - VR: VRChat.exe か vrserver.exe が動いていれば VR 中（キーボードを触らないので afk になるが、寝てはいない）
// - 部屋: スタックちゃんのカメラで顔が見えた・名前を呼んで話した時刻（server.mjs から受け取る）
// - 暗さ: カメラの明るさ（明かりを消した部屋は 30 前後）
// 寝た時刻 = PC から離れた時刻・最後に顔が見えた時刻・最後に話した時刻・「おやすみ」と言った時刻のうち、いちばん遅いもの。
// そこから 30 分（「おやすみ」と言っていれば 15 分）、PC にも戻らず、顔も声もなければ寝たとみなす。
// 「おやすみ」と言っていないときは、21 時〜9 時に始まって、部屋が暗いときだけ寝たとみなす（昼の外出を寝たと取らない）。
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

export const RULES = { sleepH: 7.5, noon: 12, lead: 60, leadOnline: 30 }
const MIN = 60_000
const ASLEEP_AFTER = 30 * MIN, ASLEEP_AFTER_SAID = 15 * MIN
const ONSET_FROM = 21, ONSET_TO = 9
const UP_AFTER = 20 * MIN // 寝ている途中で PC に戻っても、20 分続けて使っていなければ（トイレなど）同じ眠りの続きとみなす
const NOT_SLEEP = 90 * MIN // それより短く PC に戻ったら、寝ていなかった（離席）とみなす
const RING_EVERY = 45_000, RING_MAX = 120 * MIN
const DARK = 45
const AWAKE_MIN = 4 * 3600_000 // 起きてから 4 時間は、「おやすみ」と言わない限り寝たとみなさない（朝に部屋を出たのを二度寝と取って、だれもいない部屋で鳴らさない）
const FILE = 'data/sleep.json', LOG = 'data/sleep.jsonl', PRESENCE = 'data/presence.log'

const pad = n => String(n).padStart(2, '0')
const fmt = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}` }
const hm = t => { const d = new Date(t); return `${d.getHours()}時${d.getMinutes() ? `${d.getMinutes()}分` : ''}` }
const dur = ms => { const m = Math.round(ms / MIN); return `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}` }
const inWindow = t => { const h = new Date(t).getHours(); return h >= ONSET_FROM || h < ONSET_TO }
function noonAfter(t) { const d = new Date(t); d.setHours(RULES.noon, 0, 0, 0); if (d.getTime() <= t) d.setDate(d.getDate() + 1); return d.getTime() }
function clockAfter(t, hhmm) { const [h, m] = hhmm.split(':').map(Number); const d = new Date(t); d.setHours(h, m || 0, 0, 0); if (d.getTime() <= t) d.setDate(d.getDate() + 1); return d.getTime() }

// 起こす時刻: 寝てから 7.5 時間・昼の 12 時・予定の前・本人が言った時刻 のうち、いちばん早いもの
export function wakeTime(onset, event, wakeBy) {
  const c = [{ at: onset + RULES.sleepH * 3600_000, why: `寝てから${RULES.sleepH}時間` }, { at: noonAfter(onset), why: `昼の${RULES.noon}時` }]
  if (event?.start) c.push({ at: event.start - (event.online ? RULES.leadOnline : RULES.lead) * MIN, why: `${hm(event.start)}の「${event.title}」の前` })
  if (wakeBy) c.push({ at: clockAfter(onset, wakeBy), why: `${wakeBy}までにと言われた` })
  return c.reduce((a, b) => (b.at < a.at ? b : a))
}

// ActivityWatch の afk。{ afk, since } か、読めなければ null
let awBucket
async function readAfk() {
  try {
    awBucket ??= Object.keys(await (await fetch('http://127.0.0.1:5600/api/0/buckets/', { signal: AbortSignal.timeout(3000) })).json()).find(k => k.startsWith('aw-watcher-afk_'))
    if (!awBucket) return null
    const [e] = await (await fetch(`http://127.0.0.1:5600/api/0/buckets/${awBucket}/events?limit=1`, { signal: AbortSignal.timeout(3000) })).json()
    return e ? { afk: e.data.status === 'afk', since: Date.parse(e.timestamp) } : null
  } catch { awBucket = undefined; return null }
}
const readVr = () => new Promise(ok => execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => ok(!err && /"(VRChat|vrserver)\.exe"/i.test(out))))

// 朝の予定（Google カレンダー）。claude -p にカレンダーのコネクタで読ませる。{ start, title, online } か null
export function readEvent(from, to) {
  const iso = t => new Date(t).toLocaleString('sv').slice(0, 16)
  const prompt = `Google カレンダーの全カレンダー（祝日は除く）から、${iso(from)}〜${iso(to)}（日本時間）に始まる予定を調べ、時刻のある予定（終日の予定は除く）のうち最初のものを1つだけ、次の JSON 1行だけで答えて。説明は書かない。{"start":"YYYY-MM-DDTHH:MM","title":"…","online":true/false} 予定がなければ {"start":null}。online は場所がオンライン・URL・Zoom・Meet 等なら true。`
  return new Promise(ok => {
    const p = spawn('claude', ['-p', '--model', 'claude-haiku-5-5', '--tools', '', '--allowedTools', 'mcp__claude_ai_Google_Calendar__list_events,mcp__claude_ai_Google_Calendar__list_calendars', '--no-session-persistence', prompt], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const t = setTimeout(() => p.kill(), 180_000)
    p.stdout.on('data', d => { out += d })
    p.on('close', () => {
      clearTimeout(t)
      try {
        const j = JSON.parse(out.match(/\{[^{}]*"start"[^{}]*\}/)?.[0])
        ok(j.start ? { start: Date.parse(j.start + ':00+09:00'), title: String(j.title ?? '予定'), online: !!j.online } : { start: null })
      } catch { ok(undefined) } // 読めなかった（あとでもう一度）
    })
  })
}

// api: { log, note, now, face(), talk(), bright(), connected(), idle(), say(text, emotion), volume(v)→Promise, getVolume()→Promise<number>, move(a), led(r,g,b), afk?, vr?, event? }
export function createSleep(api) {
  const now = api.now ?? Date.now
  const afkOf = api.afk ?? readAfk, vrOf = api.vr ?? readVr, eventOf = api.event ?? readEvent
  let st = { sleep: null, bed: 0, wakeBy: '', lastUp: 0 }
  try { if (existsSync(FILE)) st = { ...st, ...JSON.parse(readFileSync(FILE, 'utf8')) } } catch {}
  const save = () => { try { writeFileSync(FILE, JSON.stringify(st, null, 1)) } catch {} }
  let presence = '', vr = false, vrAt = 0, afk = null, lastRing = 0, ringN = 0, fetching = false

  function setPresence(p) {
    if (p === presence) return
    presence = p
    try { appendFileSync(PRESENCE, `${new Date(now()).toLocaleString('sv').slice(0, 16)} ${p}\n`) } catch {}
  }

  async function startSleep(onset, by) {
    st.sleep = { onset, by, detected: now(), event: undefined, ...wakeTime(onset, null, st.wakeBy) }
    st.sleep.wakeAt = st.sleep.at; delete st.sleep.at
    st.bed = 0
    save()
    api.log('寝たとみなした', fmt(onset), by, `起こすのは ${fmt(st.sleep.wakeAt)}（${st.sleep.why}）`)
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

  function endSleep(how) {
    const s = st.sleep
    if (!s) return
    const up = s.upAt && (how === '離席' || how === '自分で起きた') ? s.upAt : now()
    const rec = { onset: new Date(s.onset).toLocaleString('sv'), up: new Date(up).toLocaleString('sv'), hours: +((up - s.onset) / 3600_000).toFixed(2), how, by: s.by, wakeAt: new Date(s.wakeAt).toLocaleString('sv'), why: s.why, ringFrom: s.ringFrom ? new Date(s.ringFrom).toLocaleString('sv') : null, event: s.event?.start ? { start: new Date(s.event.start).toLocaleString('sv'), title: s.event.title } : null }
    if (how !== '離席') try { appendFileSync(LOG, JSON.stringify(rec) + '\n') } catch {}
    api.log(how === '離席' ? '寝ていなかった（離席）' : '起きた', how, `${fmt(s.onset)} → ${fmt(up)}（${dur(up - s.onset)}）`)
    if (how !== '離席') api.note('スタックちゃん（睡眠）', `${fmt(s.onset)} に寝て ${fmt(up)} に起きた（${dur(up - s.onset)}、${how}）`)
    const ringing = !!s.ringFrom
    st.sleep = null; st.wakeBy = ''
    if (how !== '離席') st.lastUp = up
    save()
    if (ringing) stopRing(how, up - s.onset, s.event, s.volume0)
  }

  // ---- 鳴らす ----
  async function ring() {
    const s = st.sleep
    if (!s.ringFrom) { s.ringFrom = now(); save(); ringN = 0; api.log('起こし始めた', s.why); s.volume0 = await api.getVolume().catch(() => undefined); save() } // 元の音量は眠りの記録に残す（途中でサーバーを立ち上げ直しても戻せるように）
    if (now() - s.ringFrom > RING_MAX) { api.log('起こすのをやめた（2 時間たっても PC にも顔にも反応がない）'); return endSleep('起きなかった') }
    if (now() - lastRing < RING_EVERY || !api.connected() || !api.idle()) return
    lastRing = now()
    ringN++
    const v = Math.min(100, Math.max(s.volume0 ?? 70, 60) + (ringN - 1) * 10)
    await api.volume(v).catch(() => {})
    api.led(Math.min(168, 40 + ringN * 20), Math.min(120, 20 + ringN * 12), 0)
    const ev = s.event?.start && s.event.start > now() ? `${hm(s.event.start)}から「${s.event.title}」があるのだ。` : ''
    const slept = `${dur(now() - s.onset)}寝たのだ。`
    const lines = ringN === 1
      ? [`おはようなのだ。${hm(now())}なのだ。${slept}${ev}そろそろ起きるのだ。`]
      : ringN < 4
        ? [`${hm(now())}なのだ。起きるのだ〜。${ev}`, `朝なのだ。${slept}もう十分なのだ。`, `起きる時間なのだ。ベッドから出て、ボクの前まで来るのだ。`]
        : [`まだ寝てるのだ？ボクの前で顔を見せるか、PC をさわるまで止まらないのだ。`, `起きるのだ！起きるのだ！${ev}`, `${hm(now())}なのだ！もう起きる時間なのだ！`, `ベッドから出るのだ〜！ボクはここで待ってるのだ！`]
    api.say(lines[Math.floor(Math.random() * lines.length)], ringN < 4 ? 'happy' : 'angry')
    // 首を元気に振る（起きたら PC かスタックちゃんのところへ来るので、そのとき顔を見つけられるように正面へ戻す）
    api.move({ pitch: 45, speed: 500 }); setTimeout(() => api.move({ pitch: 15, speed: 500 }), 500); setTimeout(() => api.move({ yaw: 0, pitch: 25, speed: 300 }), 1100)
  }
  function stopRing(how, slept, event, volume0) {
    const ev = event?.start && event.start > now() ? `${hm(event.start)}から「${event.title}」なのだ。` : ''
    if (how !== '起きなかった') api.say(`おはようなのだ！${dur(slept)}寝たのだ。${ev}今日もがんばるのだ。`, 'happy')
    api.led(0, 0, 0)
    if (volume0 !== undefined) setTimeout(() => api.volume(volume0).catch(() => {}), 15_000)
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
      if (st.bed && t - st.bed > 3 * 3600_000) { st.bed = 0; save() } // 「おやすみ」から 3 時間たっても寝なかった

      if (s) {
        if (s.ringFrom) { // 鳴っている。PC をさわったか、スタックちゃんの前で顔が見えたら止める
          setPresence('寝ている（起こしている）')
          if (!afk.afk) return endSleep('PC をさわった')
          if (face > s.ringFrom) return endSleep('スタックちゃんの前に来た')
          return await ring()
        }
        if (!afk.afk) { // 寝ている途中で PC に戻った
          s.upAt ??= afk.since; save()
          setPresence('PC')
          if (s.upAt - s.onset < NOT_SLEEP && t - s.upAt > 3 * MIN) return endSleep('離席')
          if (t - s.upAt > UP_AFTER) return endSleep('自分で起きた')
          return
        }
        if (s.upAt) { delete s.upAt; save() } // また離れた。同じ眠りの続き
        setPresence('寝ている')
        if (s.event === undefined) fetchEvent()
        if (t >= s.wakeAt) return await ring()
        return
      }

      // 寝ていない。いまの居場所
      if (!afk.afk) setPresence('PC')
      else if (vr) setPresence('VR')
      else if (t - Math.max(face, talk) < 10 * MIN) setPresence('部屋にいる')
      else setPresence('離れている')

      // 寝たか
      if (!afk.afk || vr) return
      const onset = Math.max(afk.since, face, talk, st.bed)
      if (onset <= st.lastUp) return // 起きたあと、まだ PC にも顔にも声にも戻っていない（同じ離れている間を二度数えない）
      if (st.bed && t - onset >= ASLEEP_AFTER_SAID) return await startSleep(onset, '「おやすみ」と言った')
      if (t - onset >= ASLEEP_AFTER && inWindow(onset) && api.bright() < DARK && onset - st.lastUp > AWAKE_MIN) return await startSleep(onset, 'PC から離れて暗い')
    } catch (e) { api.log('睡眠の見回り', e.message) } finally { ticking = false }
  }

  // ---- 頭（Claude）からの道具 ----
  function tool({ bed, wake_by } = {}) {
    const out = []
    if (bed) { st.bed = now(); save(); api.log('「おやすみ」を聞いた'); out.push('寝る合図を受け取った。PC から離れて 15 分静かなら、そこから寝たとみなす') }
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
    else lines.push(`次に寝たら: 寝てから${RULES.sleepH}時間・昼${RULES.noon}時・朝の予定の1時間前（オンラインは30分前）${st.wakeBy ? `・${st.wakeBy}` : ''} のうち早い時刻に起こす。PC をさわるか、ボクの前で顔を見せるまで止まらない`)
    try {
      const recs = readFileSync(LOG, 'utf8').trim().split('\n').slice(-7).map(l => JSON.parse(l))
      if (recs.length) lines.push('最近の眠り: ' + recs.map(r => `${r.onset.slice(5, 16)}→${r.up.slice(11, 16)}（${r.hours}時間、${r.how}）`).join('、'))
    } catch {}
    if (s && t < s.wakeAt) lines.push(`起こすまであと ${dur(s.wakeAt - t)}`)
    return lines.join('\n')
  }

  return { tick, tool, status, ringing: () => !!st.sleep?.ringFrom, presence: () => presence, state: () => st }
}
