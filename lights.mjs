// 部屋の明かり（SwitchBot シーリングライト。12/7 時点では未着）。SwitchBot の公開 API v1.1 で動かす。
// 本人の原文（12/7）:「寝るときは電気を消したいし、まだ届いていないけどSwitchBOTのライトが届くはずで、自分が寝落ちしてたら勝手に部屋を暗くするみたいなことも将来的にはしたい」
//
// 使い始め: SwitchBot アプリ → プロフィール → 設定 → アプリバージョンを 10 回たたく → 開発者向けオプション で
// トークンとクライアントシークレットを出し、data/switchbot.json に {"token":"…","secret":"…"} と書く（コミットしない）。
// どのライトかは自動で探す（シーリングライトが 1 つなら、それ）。`node lights.mjs list` で確かめられる。
// 書いていなければ、明かりの動きは全部とばす（ほかは動く）。
import { createHmac, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const FILE = 'data/switchbot.json'
const API = 'https://api.switch-bot.com/v1.1'
const MIN = 60_000

export function createLights({ log = console.log } = {}) {
  let cfg = null, lastError = '', lastDone = '', sunriseTimer = null
  const read = () => { try { cfg = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null } catch (e) { cfg = null; lastError = `${FILE} が読めない` } return cfg }
  read()
  const ok = () => !!(read()?.token && cfg?.secret)

  async function call(method, path, body) {
    const t = String(Date.now()), nonce = randomUUID()
    const sign = createHmac('sha256', cfg.secret).update(cfg.token + t + nonce).digest('base64')
    const r = await fetch(API + path, { method, headers: { Authorization: cfg.token, sign, t, nonce, 'Content-Type': 'application/json; charset=utf8' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.statusCode !== 100) throw new Error(`SwitchBot ${r.status} ${j.statusCode ?? ''} ${j.message ?? ''}`.trim())
    return j.body
  }
  async function devices() { return (await call('GET', '/devices')).deviceList ?? [] }
  async function light() {
    if (cfg.deviceId) return cfg.deviceId
    const d = (await devices()).find(d => /Ceiling Light|Color Bulb|Strip Light/i.test(d.deviceType))
    if (!d) throw new Error('SwitchBot にシーリングライトが見つからない')
    cfg.deviceId = d.deviceId
    try { writeFileSync(FILE, JSON.stringify(cfg, null, 1)) } catch {}
    log('明かり', `${d.deviceName}（${d.deviceType}）を使う`)
    return d.deviceId
  }
  async function command(command, parameter = 'default') {
    if (!ok()) return false
    try {
      await call('POST', `/devices/${await light()}/commands`, { command, parameter: String(parameter), commandType: 'command' })
      lastDone = `${new Date().toLocaleTimeString('sv').slice(0, 5)} ${command} ${parameter === 'default' ? '' : parameter}`.trim()
      lastError = ''
      return true
    } catch (e) { lastError = e.message; log('明かり', command, e.message); return false }
  }
  // いまの明かり。{ power: 'on'|'off', brightness, colorTemperature } か、読めなければ null
  async function state() {
    if (!ok()) return null
    try { const b = await call('GET', `/devices/${await light()}/status`); return { power: b.power, brightness: b.brightness, colorTemperature: b.colorTemperature } }
    catch (e) { lastError = e.message; log('明かり', 'status', e.message); return null }
  }
  const stopSunrise = () => { clearTimeout(sunriseTimer); sunriseTimer = null }
  const off = () => { stopSunrise(); return command('turnOff') }
  async function on(brightness = 100, kelvin) {
    stopSunrise()
    if (!(await command('turnOn'))) return false
    await command('setBrightness', Math.max(1, Math.min(100, Math.round(brightness))))
    if (kelvin) await command('setColorTemperature', Math.max(2700, Math.min(6500, Math.round(kelvin))))
    return true
  }
  // 朝日のように、ms かけて 1% の電球色から 100% の昼白色へ上げる（1 分ごと）
  async function sunrise(ms) {
    stopSunrise()
    const from = Date.now(), steps = Math.max(1, Math.round(ms / MIN))
    if (!(await command('turnOn'))) return false
    const step = async i => {
      const p = Math.min(1, i / steps)
      await command('setBrightness', Math.max(1, Math.round(p * p * 100)))
      await command('setColorTemperature', Math.round(2700 + p * 2300))
      if (p < 1) sunriseTimer = setTimeout(() => step(i + 1), Math.max(0, from + (i + 1) * MIN - Date.now()))
    }
    await step(0)
    return true
  }
  const status = () => ok() ? (lastError ? `つながらない（${lastError}）` : `使える${lastDone ? `（最後: ${lastDone}）` : ''}`) : '未設定（data/switchbot.json にトークンを書くと使える）'
  return { ok, on, off, sunrise, stopSunrise, state, status, devices: () => ok() ? devices() : Promise.resolve([]) }
}

// node lights.mjs list | on [明るさ] [色温度] | off | sunrise [分]
if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const l = createLights()
  const [cmd = 'list', a, b] = process.argv.slice(2)
  if (!l.ok()) { console.log(l.status()); process.exit(1) }
  if (cmd === 'list') { for (const d of await l.devices()) console.log(d.deviceId, d.deviceType, d.deviceName); console.log(await l.state()) }
  else if (cmd === 'on') console.log(await l.on(+a || 100, +b || undefined))
  else if (cmd === 'off') console.log(await l.off())
  else if (cmd === 'sunrise') { await l.sunrise((+a || 3) * MIN); console.log('上げている…（Ctrl+C で止める）') }
  console.log(l.status())
}
