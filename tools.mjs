// スタックちゃんの体を Claude から動かす道具（MCP、stdio）。server.mjs が起動する claude -p に渡す。
// 中身は server.mjs の /tool へ頼むだけ。つながっている本体の MCP の道具を呼ぶ。
import { createInterface } from 'node:readline'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const PORT = process.env.STACKCHAN_PORT ?? '8003'
const tools = [
  {
    name: 'look', device: 'self.camera.take_photo',
    description: '本体のカメラで今見えているものを撮って、その写真を見る。「見て」「これ何」「どう見える」と言われたとき、部屋や本人の様子を確かめたいときに使う。',
    inputSchema: { type: 'object', properties: { question: { type: 'string', description: '写真で確かめたいこと' } } },
  },
  {
    name: 'move_head', device: 'self.robot.set_head_angles',
    description: '首を動かす。yaw は左右（-128〜128、マイナスが自分の左）、pitch は上下（0〜90、90 が真上。ふだんは 5〜85）。自然な動きは ±45 度以内、speed 150。うなずく・首をかしげる・そちらを見る、に使う。',
    inputSchema: { type: 'object', properties: { yaw: { type: 'integer' }, pitch: { type: 'integer' }, speed: { type: 'integer' } } },
  },
  {
    name: 'set_led', device: 'self.robot.set_led_color',
    description: '本体の LED の色を変える（部屋の照明ではない）。各 0〜168。消すときは全部 0。',
    inputSchema: { type: 'object', properties: { red: { type: 'integer' }, green: { type: 'integer' }, blue: { type: 'integer' } }, required: ['red', 'green', 'blue'] },
  },
  {
    name: 'set_volume', device: 'self.audio_speaker.set_volume',
    description: 'スピーカーの音量を変える（0〜100）。',
    inputSchema: { type: 'object', properties: { volume: { type: 'integer' } }, required: ['volume'] },
  },
  {
    name: 'set_voice', device: 'voice',
    description: '自分の話す速さと声を変える。speed は 0.8〜1.6（ふだん 1.1、大きいほど速い）。speaker は VOICEVOX の話者番号（3 ずんだもん、8 春日部つむぎ、2 四国めたん、13 青山龍星 など）。「速い」「聞き取りにくい」と言われたら speed を 0.1 ずつ下げる。設定は残る。',
    inputSchema: { type: 'object', properties: { speed: { type: 'number' }, speaker: { type: 'integer' } } },
  },
  {
    name: 'recall', device: 'local',
    description: '前の会話の記録（data/transcripts、日ごと。本人の言葉・自分の返事・名前なしで聞き流した言葉）を探す。「前に何て言ってた？」「昨日の話」「覚えてる？」のときや、最初に読んだ記録より前のことが要るときに使う。words は空白区切りで全部を含む行を探す。date（YYYY-MM-DD）だけなら、その日の記録を全部返す。',
    inputSchema: { type: 'object', properties: { words: { type: 'string' }, date: { type: 'string' } } },
  },
  {
    name: 'talk_mode', device: 'talk_mode',
    description: '会話の受け方を変える。end: この返事を最後に会話を終える（「もう大丈夫」「静かにしてて」）。game: ゲームや人との通話の間、名前を呼ばれたときに 1 回だけ答える。normal: ふだんに戻す。',
    inputSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['end', 'game', 'normal'] } }, required: ['mode'] },
  },
  {
    name: 'recording', device: 'recording',
    description: '直前 30 分の録音。save: 残す（minutes で直前の何分か。省くと 30 分）。stop: 録音を止めて覚えている分も捨てる。start: また始める。forget: 直前の 10 分と、その間に残したファイルを消す。はっきり頼まれたときだけ使う。',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['save', 'stop', 'start', 'forget'] }, minutes: { type: 'integer' } }, required: ['action'] },
  },
  {
    name: 'sleep', device: 'sleep',
    description: '寝る・起きるの記録と、寝た時刻から起こす目覚まし。「おやすみ」「もう寝る」と言われたら bed: true（部屋の明かりがつながっていれば、少し暗くして 1 分後に消す）。「明日は8時に起こして」「何時までに起こして」は wake_by に "08:00"（次に寝たとき1回だけ。寝てから7.5時間・昼12時・朝の予定の前、より早ければこれを使う）。何も入れなければ、いまの居場所・寝た時刻・起こす予定・最近の眠りを返す。止める・やめる機能はない（本人の決まり: ベッドから出るまで止めない）。',
    inputSchema: { type: 'object', properties: { bed: { type: 'boolean' }, wake_by: { type: 'string' } } },
  },
  {
    name: 'set_alarm', device: 'alarm',
    description: '決めた時刻に声をかける（目覚まし・タイマー）。time は "07:30"（過ぎていれば明日）、date は "2026-12-08"（省略可）、in_minutes は何分後か。message は時間に読み上げる言葉（「おはよう、7時半だよ」など、話し言葉で）。返事があるまで 2 分ごとに 5 回まで言う。cancel に時刻か言葉を入れると消す。何も入れなければ一覧。',
    inputSchema: { type: 'object', properties: { time: { type: 'string' }, date: { type: 'string' }, in_minutes: { type: 'number' }, message: { type: 'string' }, cancel: { type: 'string' } } },
  },
]

// 会話の記録を探す（server.mjs が data/transcripts/YYYY-MM-DD.md に書いている）
const DIR = fileURLToPath(new URL('data/transcripts/', import.meta.url))
function recall({ words = '', date = '' }) {
  const days = readdirSync(DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort()
  if (date && !words) {
    const f = days.find(d => d.startsWith(date))
    return f ? readFileSync(DIR + f, 'utf8').slice(-12000) : `${date} の記録はない（記録がある日: ${days.map(d => d.slice(0, 10)).join(' ')}）`
  }
  const keys = words.split(/\s+/).filter(Boolean).map(k => k.toLowerCase())
  const hits = days.filter(d => !date || d.startsWith(date)).flatMap(d => readFileSync(DIR + d, 'utf8').split(/\r?\n/)
    .filter(l => l && keys.every(k => l.toLowerCase().includes(k))).map(l => `${d.slice(0, 10)} ${l.slice(2)}`))
  return hits.length ? hits.slice(-60).join('\n') : '見つからなかった'
}

const send = m => process.stdout.write(JSON.stringify(m) + '\n')
createInterface({ input: process.stdin }).on('line', async line => {
  let m
  try { m = JSON.parse(line) } catch { return }
  const reply = result => send({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stackchan', version: '1.0.0' } })
  if (m.method === 'tools/list') return reply({ tools: tools.map(({ device, ...t }) => t) })
  if (m.method === 'tools/call') {
    const tool = tools.find(t => t.name === m.params.name)
    if (!tool) return reply({ content: [{ type: 'text', text: '知らない道具です' }], isError: true })
    let args = { ...m.params.arguments }
    if (tool.name === 'recall') {
      try { return reply({ content: [{ type: 'text', text: recall(args) }] }) } catch (e) { return reply({ content: [{ type: 'text', text: `記録を読めなかった: ${e.message}` }], isError: true }) }
    }
    if (tool.name === 'move_head') args = { yaw: args.yaw ?? -9999, pitch: args.pitch ?? -9999, speed: args.speed ?? 150 }
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/tool`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: tool.device, arguments: args }), signal: AbortSignal.timeout(30_000) })
      const out = await r.json()
      if (!r.ok) return reply({ content: [{ type: 'text', text: out.error ?? `失敗 ${r.status}` }], isError: true })
      if (out.image) return reply({ content: [{ type: 'image', data: out.image, mimeType: 'image/jpeg' }, { type: 'text', text: `撮った写真（${out.path}）` }] })
      return reply({ content: [{ type: 'text', text: typeof out.result === 'string' ? out.result : JSON.stringify(out.result) }] })
    } catch (e) {
      return reply({ content: [{ type: 'text', text: `本体に届きませんでした: ${e.message}` }], isError: true })
    }
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } })
})
