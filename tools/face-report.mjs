// data/face-trace.log（server.mjs が顔を探すたびに 1 行残す）をまとめる。
// node tools/face-report.mjs [何時間前から（既定 24）]
// 列: 時刻 / なぜ見たか / 首の角度 / 明るさ / いちばん大きい顔（中心x,中心y,大きさ,確からしさ）/ 顔の数
// 写真は data/face-trace/<時刻>-face|none.jpg（新しい 300 枚）。見落としと見間違いは写真と見比べて確かめる。
import { readFileSync } from 'node:fs'
const hours = +(process.argv[2] ?? 24), since = Date.now() - hours * 3600_000
const rows = readFileSync(new URL('../data/face-trace.log', import.meta.url), 'utf8').trim().split('\n').map(l => l.split('\t'))
  .map(([t, why, at, bright, face, n]) => ({ t, why, at, bright: +bright, face: face === '-' ? null : face.split(',').map(Number), n: +n }))
  .filter(r => new Date(r.t.replace(' ', 'T')).getTime() >= since)
const pct = (a, b) => b ? `${Math.round(a / b * 100)}%` : '-'
console.log(`直近 ${hours} 時間: ${rows.length} 回見た`)
for (const [name, f] of [['明るい（45 以上）', r => r.bright >= 45], ['暗い（45 未満）', r => r.bright < 45]]) {
  const g = rows.filter(f), hit = g.filter(r => r.face)
  console.log(`${name}: ${g.length} 回、顔あり ${hit.length}（${pct(hit.length, g.length)}）、そのうち確からしさ 0.85 未満 ${hit.filter(r => r.face[3] < 0.85).length}`)
}
const byHour = {}
for (const r of rows) { const h = r.t.slice(0, 13); (byHour[h] ??= [0, 0])[0]++; if (r.face) byHour[h][1]++ }
console.log('\n時間ごと（見た回数 / 顔あり）'); for (const [h, [a, b]] of Object.entries(byHour)) console.log(`${h}時  ${a} / ${b}`)
const edge = rows.filter(r => r.face && (r.face[1] > 200 || r.face[1] < 40 || r.face[0] < 40 || r.face[0] > 280))
console.log(`\n顔が写真の端（切れかけ）: ${edge.length} 回`)
console.log('\n暗いのに顔ありと判定（見間違いの候補。写真を見る）'); for (const r of rows.filter(r => r.face && r.bright < 45).slice(-10)) console.log(r.t, r.bright, r.face.join(','))
