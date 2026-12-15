// 本体のふりをして会話を1往復ためす: node test-client.mjs "今日は何曜日？"
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import OpusScript from 'opusscript'

const text = process.argv[2] ?? 'スタックちゃん、きみの名前は？'
const token = readFileSync('data/token.txt', 'utf8').trim()
const vv = async (path, body) => fetch('http://127.0.0.1:50021' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
const q = await (await vv(`/audio_query?speaker=8&text=${encodeURIComponent(text)}`)).json()
const wav = Buffer.from(await (await vv('/synthesis?speaker=8', JSON.stringify({ ...q, outputSamplingRate: 16000, outputStereo: false }))).arrayBuffer())
const pcm = Buffer.concat([wav.subarray(wav.indexOf('data') + 8), Buffer.alloc(16000 * 2 * 1.5)]) // 話したあと1.5秒の無音
const enc = new OpusScript(16000, 1, OpusScript.Application.VOIP), dec = new OpusScript(24000, 1, OpusScript.Application.AUDIO)

const ws = new WebSocket('ws://127.0.0.1:8003/xiaozhi/v1/', { headers: { Authorization: `Bearer ${token}`, 'Protocol-Version': '1', 'Device-Id': 'test', 'Client-Id': 'test' } })
const t0 = Date.now(), out = []
const at = () => ((Date.now() - t0) / 1000).toFixed(2) + 's'
ws.on('message', (d, bin) => {
  if (bin) { out.push(Buffer.from(dec.decode(d))); return }
  const m = JSON.parse(d)
  if (m.type === 'mcp') {
    console.log(at(), 'mcp', m.payload.method)
    const result = m.payload.method === 'tools/list' ? { tools: [] } : {}
    ws.send(JSON.stringify({ session_id: m.session_id, type: 'mcp', payload: { jsonrpc: '2.0', id: m.payload.id, result } }))
  } else console.log(at(), JSON.stringify(m))
  if (m.type === 'tts' && m.state === 'stop') {
    const all = Buffer.concat(out), h = Buffer.alloc(44)
    h.write('RIFF'); h.writeUInt32LE(36 + all.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
    h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(all.length, 40)
    writeFileSync('data/test-reply.wav', Buffer.concat([h, all]))
    console.log(at(), `返事の音 ${(all.length / 48000).toFixed(1)} 秒 → data/test-reply.wav`)
    ws.close()
  }
})
ws.on('open', async () => {
  ws.send(JSON.stringify({ type: 'hello', version: 1, features: { mcp: true }, transport: 'websocket', audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 } }))
  await delay(500)
  ws.send(JSON.stringify({ type: 'listen', state: 'start', mode: 'auto' }))
  const wait = +(process.env.WAIT ?? 0) // WAIT=35 で、黙って待ってから話す（名前で起きるかをためす）
  if (wait) { console.log(at(), `${wait} 秒だまって待つ`); for (let i = 0; i < wait * 1000 / 60; i++) { ws.send(Buffer.from(enc.encode(Buffer.alloc(1920), 960))); await delay(60) } }
  for (let o = 0; o + 1920 <= pcm.length; o += 1920) { ws.send(Buffer.from(enc.encode(pcm.subarray(o, o + 1920), 960))); await delay(60) }
  console.log(at(), '話し終えた')
})
ws.on('close', () => process.exit(0))
setTimeout(() => { console.log('時間切れ'); process.exit(1) }, 90_000 + (+(process.env.WAIT ?? 0)) * 1000)
