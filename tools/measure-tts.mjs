import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { TEST_TEXT } from '../speech-metrics.mjs'

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1:8003' },
  n: { type: 'string', short: 'n', default: '3' },
  help: { type: 'boolean', short: 'h' },
} })
if (values.help) {
  console.log('node tools/measure-tts.mjs [--host 127.0.0.1:8003] [--n 3]')
  process.exit(0)
}

const rows = []
async function main() {
  const n = Number(values.n)
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('--n は 1 以上の整数で指定してください')
  const base = new URL(values.host.includes('://') ? values.host : 'http://' + values.host)
  async function request(path, data) {
    const r = await fetch(new URL(path, base), {
      signal: AbortSignal.timeout(data ? 90_000 : 5000), redirect: 'error',
      ...(data && { method: 'POST', headers: { 'content-type': 'application/json', 'x-stackchan-measure': '1' }, body: JSON.stringify(data) }),
    })
    if (r.status === 409 && !(await request('/health')).connected) throw new Error('本体がつながっていません')
    if (!r.ok) throw new Error(`${path} HTTP ${r.status}` + (r.status === 409 ? ' 発話中です' : ''))
    return r.json()
  }
  for (let i = 0; i < n; i++) {
    if (!(await request('/health')).connected) throw new Error('本体がつながっていません')
    if (i === 0 && !Array.isArray((await request('/metrics?n=1')).speech)) throw new Error('計測に対応したサーバーが必要です')
    console.log(`${i + 1}/${n} 回目を読み上げます`)
    const { metric_id } = await request('/tool', { name: 'say', arguments: { text: TEST_TEXT } })
    let row
    const until = performance.now() + 5000
    do {
      const { speech } = await request('/metrics?n=20')
      row = speech.find(m => m.source === 'say' && m.id === metric_id)
      if (row) break
      await delay(150)
    } while (performance.now() < until)
    if (!row || row.interrupted) {
      if (!(await request('/health')).connected) throw new Error('本体がつながっていません')
      throw new Error('送信が完了していません。サーバーの読み上げログを確認してください')
    }
    const d = row.diag
    if (d.complete === false) throw new Error('本体の再生終了時の診断が届きませんでした。この回は比較できません')
    rows.push({ drop: d.dropped, underrun: d.underruns, 'slow decode': d.slow_decodes,
      '最大(ms)': d.max_decode_us == null ? null : d.max_decode_us / 1000, 'slow out': d.slow_outputs,
      'rx gap': d.rx_gaps, '送信': row.frames, '受信': d.received_frames, '再生': d.played_frames,
      '最小RAM(B)': d.min_internal_free,
      '開始待ち(s)': row.first_frame_s, '音声(s)': row.audio_s, '送信(s)': row.send_s, '最大遅れ(ms)': row.max_late_ms })
    if (!i) console.log(`${row.format} ${row.sample_rate} Hz / ${row.frame_ms} ms / AHEAD ${row.ahead}`)
  }
}

try { await main() } catch (e) {
  console.error('測定を中止しました。' + e.message)
  process.exitCode = 1
}
if (rows.length) {
  const mean = {}
  for (const key of Object.keys(rows[0])) {
    const numbers = rows.map(row => row[key]).filter(Number.isFinite)
    mean[key] = numbers.length ? Number((numbers.reduce((a, b) => a + b) / numbers.length).toFixed(3)) : null
  }
  console.log('say には聞き取りがないため、開始待ちはサーバーのリクエスト受信から最初のフレーム送信まで。診断なし・不明は「—」で平均から除外します。')
  console.table(Object.fromEntries([...rows, mean].map((row, i) => [
    i === rows.length ? '平均' : i + 1, Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? '—'])),
  ])))
}
