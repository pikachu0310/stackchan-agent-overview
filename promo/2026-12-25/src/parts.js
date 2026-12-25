// 図（docs/images/flow.png）と動画で同じ絵を使うための部品。どれも SVG の文字列を返す。
// ロボットは自作の簡単な絵。色は「流れている物」で決める: 音=橙、文字=青、写真=緑
const C = { ink: '#1d2433', soft: '#5b6475', line: '#c9c4b8', paper: '#f7f4ec', card: '#ffffff', out: '#e6eaf2', sound: '#e8590c', text: '#1f63d6', photo: '#12805c', screen: '#161b26' }
const cl = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const ease = x => { x = cl(x); return x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2 }
const T = (x, y, s, size, o = {}) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${o.w ?? 800}" fill="${o.fill ?? C.ink}" text-anchor="${o.a ?? 'middle'}" opacity="${o.op ?? 1}">${s}</text>`
const box = (x, y, w, h, o = {}) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.r ?? 24}" fill="${o.fill ?? C.card}" stroke="${o.stroke ?? C.line}" stroke-width="${o.sw ?? 4}" ${o.dash ? `stroke-dasharray="${o.dash}"` : ''} opacity="${o.op ?? 1}"/>`

// look: 目の向き（-1〜1）、mouth: 口の開き（0〜1）、mood: normal / doubt / happy、blink: 0〜1（1 で閉じる）
function robot(x, y, s, { look = [0, 0], mouth = 0, mood = 'normal', blink = 0, turn = 0 } = {}) {
  const ex = look[0] * 16, ey = look[1] * 12, hy = 17 * (1 - blink) + 2
  const eye = cx => mood === 'happy' ? `<path d="M${cx - 20} ${-8 + ey} q20 -26 40 0" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round"/>`
    : mood === 'doubt' ? `<ellipse cx="${cx}" cy="${-14 + ey}" rx="17" ry="${Math.min(8, hy)}" fill="#fff"/>`
    : `<ellipse cx="${cx}" cy="${-14 + ey}" rx="17" ry="${hy}" fill="#fff"/>`
  const mh = 8 + mouth * 40, mw = 66 - mouth * 14
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <rect x="-104" y="190" width="92" height="46" rx="16" fill="#fff" stroke="${C.ink}" stroke-width="7"/>
    <rect x="12" y="190" width="92" height="46" rx="16" fill="#fff" stroke="${C.ink}" stroke-width="7"/>
    <rect x="-112" y="110" width="224" height="98" rx="20" fill="#fff" stroke="${C.ink}" stroke-width="7"/>
    <g transform="translate(${turn * 14} 0) rotate(${turn * 4})">
      <rect x="-160" y="-135" width="320" height="270" rx="40" fill="#fff" stroke="${C.ink}" stroke-width="7"/>
      <rect x="-132" y="-98" width="264" height="198" rx="16" fill="${C.screen}"/>
      <circle cx="0" cy="-116" r="6" fill="${C.ink}"/>
      ${eye(-64 + ex)}${eye(64 + ex)}
      <rect x="${ex * .7 - mw / 2}" y="${44 + ey * .6 - mh / 2}" width="${mw}" height="${mh}" rx="${Math.min(mh / 2, 18)}" fill="#fff"/>
    </g></g>`
}
const mug = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M38 -26 h16 a22 22 0 0 1 0 48 h-16" fill="none" stroke="${C.ink}" stroke-width="13"/><path d="M38 -26 h16 a22 22 0 0 1 0 48 h-16" fill="none" stroke="#e9b949" stroke-width="4"/><path d="M-42 -46 h84 v76 a18 18 0 0 1 -18 18 h-48 a18 18 0 0 1 -18 -18 z" fill="#e9b949" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/></g>`
const wave = (x, y, s = 1, t = 0, color = C.sound) => `<g transform="translate(${x} ${y}) scale(${s})">${[.35, .7, 1, .55, .85, .45, .25].map((h, i) => { const v = 14 + 58 * h * (.65 + .35 * Math.sin(t * 13 + i * 1.7)); return `<rect x="${(i - 3) * 17 - 5}" y="${-v / 2}" width="10" height="${v}" rx="5" fill="${color}"/>` }).join('')}</g>`
// 流れている物。どれも同じ大きさの札にして、色と形で見分ける
const packSound = (x, y, t = 0) => box(x - 84, y - 48, 168, 96, { stroke: C.sound, sw: 6 }) + wave(x, y, .95, t)
const packPhoto = (x, y) => box(x - 84, y - 60, 168, 120, { stroke: C.photo, sw: 6 }) + `<rect x="${x - 66}" y="${y - 42}" width="132" height="84" rx="8" fill="#dcefe6"/>` + mug(x, y + 4, .62)
const packText = (x, y, s, w, size = 36) => box(x - w / 2, y - 40, w, 80, { stroke: C.text, sw: 6 }) + T(x, y + size * .36, s, size, { fill: C.text })
// 流れる道。k（0〜1）まで色が付き、通ったあとが残る
const road = (d, color, k) => `<path d="${d}" fill="none" stroke="${C.line}" stroke-width="5" stroke-dasharray="3 15" stroke-linecap="round"/>` + (k > 0 ? `<path d="${d}" fill="none" stroke="${color}" stroke-width="9" pathLength="1" stroke-dasharray="${k} 2"/>` : '')
// 矢じり。dir は 0=右 90=下 180=左
const head = (x, y, dir, color) => `<path d="M-30 -20 L4 0 L-30 20 z" transform="translate(${x} ${y}) rotate(${dir})" fill="${color}"/>`
const num = (x, y, n, color) => `<circle cx="${x}" cy="${y}" r="27" fill="${color}"/>` + T(x, y + 12, n, 34, { fill: '#fff' })
