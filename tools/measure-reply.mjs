// ローカルの実機で一問だけ。タイムアウトや割り込みでも自動再試行しない。
import { setTimeout as delay } from 'node:timers/promises'

const base = 'http://127.0.0.1:' + (process.env.STACKCHAN_PORT || 8003)
async function measure() {
  const res = await fetch(base + '/tool', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stackchan-measure': '1' },
    body: JSON.stringify({ name: 'measure_reply', arguments: {} }), signal: AbortSignal.timeout(60000)
  })
  if (res.status !== 202) throw Error(res.status === 409
    ? '未接続、会話中、通常の頭を使用中、または質問の聞き取りに失敗しました。'
    : '測定を開始できませんでした。HTTP ' + res.status)
  const { metric_id } = await res.json()
  const until = Date.now() + 120000
  while (Date.now() < until) {
    await delay(500)
    const { speech } = await (await fetch(base + '/metrics?n=20', { signal: AbortSignal.timeout(5000) })).json()
    const row = speech.find(r => r.source === 'measure_reply' && r.id === metric_id)
    if (!row) continue
    console.log('聞き取り終了からの累計秒')
    console.table([{ 文字起こし: row.transcribed_s, 質問送信: row.asked_s, 最初の文字: row.first_text_s,
      合成開始: row.first_synth_start_s, 合成完了: row.first_synth_s, 最初の送信: row.first_frame_s }])
    console.table([{ 初回: row.brain_cold, 入力トークン: row.input_tokens, 道具: row.tools, 合成数: row.parts,
      文間遅れms: row.max_gap_ms, 合成遅れms: row.max_synth_late_ms, 送信遅れms: row.max_frame_late_ms }])
    if (row.interrupted) throw Error('途中で発話が中断されました。')
    return
  }
  throw Error('2 分以内に測定が完了しませんでした。')
}
measure().catch(e => { console.error(e.message); process.exitCode = 1 })
