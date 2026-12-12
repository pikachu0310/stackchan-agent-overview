import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

export const TEST_TEXT = '今日はよく晴れて、青い空に白い雲が浮かんでいます。川沿いの道をゆっくり歩くと、小さな鳥の声が聞こえてきました。気持ちのいい朝です。'

// 診断には数値だけを通す。会話・認証情報・セッション ID は保存も配信もしない。
const ram = ['internal_free', 'internal_free_bytes', 'free_internal', 'free_internal_bytes',
  'internal_ram_free', 'internal_ram_free_bytes', 'free_internal_ram', 'internal_free_heap',
  'heap_free_internal', 'heap_internal_free', 'internal_heap_free', 'free_internal_heap', 'sram_free']
const drops = ['decode_drops', 'decode_drop', 'decode_dropped', 'decode_drop_count', 'decode_dropped_frames',
  'decode_dropped_count', 'decode_queue_drops', 'dropped_frames', 'frames_dropped', 'dropped', 'drops',
  'drop', 'drop_count', 'rx_dropped', 'rx_drops', 'audio_dropped']
const underruns = ['output_underruns', 'output_underrun', 'output_underrun_count', 'underruns',
  'underrun_count', 'underrun', 'playback_underruns', 'playback_underrun_count', 'play_underruns',
  'audio_underruns', 'output_starved', 'output_starve_count']
const counts = ['received_frames', 'played_frames', 'slow_decodes', 'slow_outputs', 'rx_gaps']
const idle = ['idle0_pct', 'idle1_pct']
const fields = new Set([...counts, ...idle, 'speech_id', 'speech_start', 'max_decode_us', 'speech_max_decode_us',
  ...ram, ...drops, ...underruns, ...[...drops, ...underruns].flatMap(k => [k + '_total', k + '_delta']),
  'internal_min', 'internal_min_free', 'internal_largest', 'min_free_internal', 'min_internal_free',
  'free_heap', 'largest_internal', 'internal_min_bytes', 'internal_largest_bytes',
  'decode_queue', 'decode_queue_size', 'decode_queue_depth', 'decode_queue_len', 'decode_q', 'decode_queue_max',
  'playback_queue', 'playback_queue_size', 'playback_q', 'play_q', 'output_queue',
  'psram_free', 'ws_reconnects', 'ws_send_failures', 'rssi', 'wifi_rssi', 'rssi_dbm', 'uptime_ms', 'seq',
  'speaking', 'decoded_frames'])
function diagnostic(m, ts) {
  const row = { ts, type: 'diag' }
  for (const [key, value] of Object.entries(m)) {
    if (fields.has(key) && (Number.isFinite(value) || typeof value === 'boolean' || ((key === 'rssi' || idle.includes(key)) && value === null))) row[key] = value
  }
  return row
}

const first = (row, keys) => keys.map(k => row[k]).find(v => Number.isFinite(v) && v >= 0)
const minimum = (a, b) => b == null ? a : a == null ? b : Math.min(a, b)
const seconds = ms => Math.round(ms) / 1000

// 累積値は同じ接続の直前値との差。再起動などで小さくなったら 0 から数え直す。
function counter(row, keys, previous, field, summary) {
  const delta = first(row, keys.map(k => k + '_delta'))
  const current = first(row, keys.flatMap(k => [k + '_total', k]))
  const before = previous[field]
  if (current != null) previous[field] = current
  if (!summary) return
  const added = delta ?? (current != null && before != null ? current - (current < before ? 0 : before) : null)
  if (added != null) summary[field] = (summary[field] ?? 0) + added
}

const limit = 500
function remember(list, row) {
  list.push(row)
  if (list.length > limit) list.shift()
}

export async function createMetrics(config, log) {
  const diagnostics = [], speech = []
  const totals = { count: 0, frames: 0, audio_ms: 0, replies: 0, reply_ms: 0, acks: 0, ack_ms: 0, max_late_ms: 0,
    with_diag: 0, min_internal_free: null, dropped: null, underruns: null }
  function record(row) {
    remember(speech, row)
    totals.count++
    totals.frames += row.frames
    totals.audio_ms += row.frames * row.frame_ms
    totals.max_late_ms = Math.max(totals.max_late_ms, row.max_late_ms)
    if (row.source === 'reply' && row.reply_s != null) { totals.replies++; totals.reply_ms += Math.round(row.reply_s * 1000) }
    if (row.source === 'ack' && row.reply_s != null) { totals.acks++; totals.ack_ms += Math.round(row.reply_s * 1000) }
    if (row.diag.samples) totals.with_diag++
    totals.min_internal_free = minimum(totals.min_internal_free, row.diag.min_internal_free)
    if (row.diag.complete === false) return
    for (const key of idle) totals[key] = minimum(totals[key], row.diag[key])
    if (row.diag.max_decode_us != null) totals.max_decode_us = Math.max(totals.max_decode_us ?? 0, row.diag.max_decode_us)
    for (const key of ['dropped', 'underruns', ...counts]) {
      if (row.diag[key] != null) totals[key] = (totals[key] ?? 0) + row.diag[key]
    }
  }

  // 頻繁な GET や diag の書き込みで音声送信を止めない。再起動時だけ履歴を読む。
  async function journal(file, restore, tail = false) {
    try {
      if (existsSync(file)) {
        const start = tail ? Math.max(0, statSync(file).size - 1024 * 1024) : 0
        const lines = createInterface({ input: createReadStream(file, { start }), crlfDelay: Infinity })
        for await (const line of lines) {
          try { restore(JSON.parse(line)) } catch {} // 書きかけの行は飛ばす
        }
      }
    } catch (e) { log('計測履歴', file, e.code) }
    const stream = createWriteStream(file, { flags: 'a' })
    stream.on('error', e => log('計測の保存', file, e.code))
    return row => { if (stream.writable) stream.write(JSON.stringify(row) + '\n') }
  }
  const saveDiag = await journal('data/diag.jsonl', row => remember(diagnostics, diagnostic(row, row.ts)), true)
  const saveSpeech = await journal('data/speech-metrics.jsonl', record)
  const wsErrors = []
  let wsCount = 0
  function recordError({ ts, code }) {
    if (!Number.isFinite(Date.parse(ts)) || !/^[A-Z0-9_]{1,64}$/.test(code)) return
    wsCount++
    remember(wsErrors, { ts, code })
  }
  const saveError = await journal('data/ws-errors.jsonl', recordError)
  function wsError(error) {
    const code = /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'UNKNOWN'
    const row = { ts: new Date().toISOString(), code }
    recordError(row)
    saveError(row)
    log('websocket', code, `累計 ${wsCount} 回`)
  }
  // tts stop の後に届く本体の最終値を同じ接続・発話にだけ足す。
  let active, pending
  function flush() {
    if (!pending) return
    clearTimeout(pending.timer)
    record(pending.row)
    saveSpeech(pending.row)
    pending = undefined
  }
  function receive(session, m) {
    const row = diagnostic(m, new Date().toISOString())
    remember(diagnostics, row)
    saveDiag(row)
    const waiting = pending && pending.item.session === session && pending.row.diag.speech_id === row.speech_id
    const item = waiting ? pending.item : active
    const summary = item?.diag
    let previous = session.diagCounters ??= {}
    if (row.speech_id != null || summary?.speech_id != null) {
      if (!summary || !row.speech_id) return
      if (row.speech_start && summary.speech_id == null) {
        item.session = session
        item.counters = {}
        summary.speech_id = row.speech_id
        summary.complete = false
      }
      if (item.session !== session || row.speech_id !== summary.speech_id || summary.complete) return
      previous = item.counters
      if (row.speaking === false) summary.complete = true
    }
    if (summary) {
      summary.samples++
      summary.min_internal_free = minimum(summary.min_internal_free, first(row, ram))
      for (const key of idle) summary[key] = minimum(summary[key], row[key])
      // 起動以来の最大値では、短い発話の差を比較できない。
      if (row.speech_max_decode_us != null) summary.max_decode_us = row.speech_max_decode_us
    }
    counter(row, drops, previous, 'dropped', summary)
    counter(row, underruns, previous, 'underruns', summary)
    for (const key of counts) counter(row, [key], previous, key, summary)
    if (waiting && summary.complete) flush()
  }
  function begin(source, origin = performance.now()) {
    return { source, origin, id: randomUUID(), frames: 0, maxLate: 0,
      timing: { parts: 0, max_gap_ms: 0, max_synth_late_ms: 0, max_frame_late_ms: 0 },
      diag: { samples: 0, min_internal_free: null, dropped: null, underruns: null } }
  }
  // すべて同じ起点からの経過秒。文ごとに呼ばれても最初の時刻を保つ。
  function mark(item, key) {
    item.timing[key] ??= seconds(performance.now() - item.origin)
  }
  function start(item) {
    if (active === item) return
    finish(true)
    active = item
  }
  function sent(item, late) {
    item.last = performance.now()
    if (!item.frames) { item.first = item.last; item.ts = new Date().toISOString() }
    item.frames++
    item.timing.max_frame_late_ms = Math.max(item.timing.max_frame_late_ms, late)
    item.maxLate = Math.max(item.maxLate, late, item.timing.max_gap_ms)
  }
  function finish(interrupted = false) {
    const item = active
    active = undefined
    if (!item?.frames) return
    const { id, ts, source, frames, diag } = item
    const first_frame_s = seconds(item.first - item.origin)
    const row = { id, ts, source, interrupted, ...config, frames, audio_s: frames * config.frame_ms / 1000,
      send_s: seconds(item.last - item.first), max_late_ms: item.maxLate, first_frame_s,
      reply_s: ['reply', 'ack', 'measure_reply'].includes(source) ? first_frame_s : null,
      ...item.timing, diag }
    flush()
    if (!interrupted && diag.complete === false) {
      pending = { row, item, timer: setTimeout(flush, 4000).unref() }
      return
    }
    record(row)
    saveSpeech(row)
  }
  function read(path, n) {
    const size = Math.min(limit, Math.max(1, Math.trunc(Number(n)) || 20))
    if (path === '/diag') return { diag: diagnostics.slice(-size) }
    return { speech: speech.slice(-size), latest_diag: diagnostics.at(-1) ?? null,
      ws_errors: { count: wsCount, last_at: wsErrors.at(-1)?.ts ?? null, recent: wsErrors.slice(-size) },
      summary: { ...totals, mean_reply_s: totals.replies ? seconds(totals.reply_ms / totals.replies) : null,
        mean_ack_s: totals.acks ? seconds(totals.ack_ms / totals.acks) : null } }
  }
  return { begin, mark, start, sent, finish, receive, read, wsError }
}
