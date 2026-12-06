// スタックちゃんの体を Claude から動かす道具（MCP、stdio）。server.mjs が起動する claude -p に渡す。
// 中身は server.mjs の /tool へ頼むだけ。つながっている本体の MCP の道具を呼ぶ。
import { createInterface } from 'node:readline'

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
]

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
