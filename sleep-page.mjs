// 眠りの様子のページ（http://<PC>:8003/sleep/view）。スマホからも見られるように、夜でもまぶしくない暗い画面にする。
// 中身は sleep.mjs の view() をそのまま見せるだけ。ボタンは /sleep/do に送る。
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const pad = n => String(n).padStart(2, '0')
const hhmm = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const md = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}` }
const when = (t, now) => !t ? 'まだない' : now - t < 20 * 3600_000 ? hhmm(t) : `${md(t)} ${hhmm(t)}`
const dur = ms => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}` }
const ago = (t, now) => !t ? 'まだない' : `${when(t, now)}（${dur(now - t)}前）`
const local = s => new Date(String(s).replace(' ', 'T')).getTime()

export function sleepPage(v, { key, local: isLocal, base }) {
  const n = v.now, s = v.sleep
  let hero
  if (s?.ringFrom) hero = `<div class="big ring">起こしている</div><p>${hhmm(s.ringFrom)} から。PC をさわるか、スタックちゃんの前で顔を見せると止まる</p>`
  else if (s) hero = `<div class="big">寝ている</div><p>${when(s.onset, n)} から（${dur(n - s.onset)}）・${esc(s.by)}${s.sure ? '' : '<br><span class="warn">確かでない（「おやすみ」もスマホの「家にいる」もないまま）。3 時間より短く戻れば、出かけていたとみなす</span>'}</p>
    <div class="wake"><span>起こす</span><b>${hhmm(s.wakeAt)}</b><small>${esc(s.why)}${s.event?.start ? `<br>予定: ${when(s.event.start, n)}「${esc(s.event.title)}」` : s.event === undefined ? '<br>朝の予定を確かめ中' : ''}</small></div>`
  else if (v.ask) hero = `<div class="big">寝たか聞いている</div><p>${hhmm(v.ask.at)} に「寝ちゃったのだ？」と聞いた。3 分返事がなければ寝たとみなす</p>`
  else hero = `<div class="big">起きている</div>
    <div class="wake"><span>いま寝たら</span><b>${hhmm(v.next.at)}</b><small>${esc(v.next.why)}（朝の予定があれば早める）</small></div>
    ${v.bed ? `<p class="note">${hhmm(v.bed)} に「おやすみ」を受け取った。PC から離れて 15 分で寝たとみなす</p>` : ''}
    ${v.watch ? `<p class="note">二度寝を見張っている（${hhmm(v.watch.until)} まで）</p>` : ''}`

  // 最近 14 回の眠り。横軸は昼 12 時から次の昼 12 時
  const recs = v.history.slice(-14).reverse()
  const bar = r => {
    const on = local(r.onset), d = new Date(on), start = ((d.getHours() + d.getMinutes() / 60) - 12 + 24) % 24, len = Math.max(0.1, r.hours)
    const segs = start + len <= 24 ? [[start, len]] : [[start, 24 - start], [0, start + len - 24]]
    return segs.map(([a, l]) => `<i style="left:${(a / 24 * 100).toFixed(1)}%;width:${(Math.min(l, 24) / 24 * 100).toFixed(1)}%"></i>`).join('')
  }
  const rows = recs.map(r => `<tr><td>${md(local(r.onset))}</td><td class="tl">${bar(r)}</td><td>${r.onset.slice(11, 16)}→${r.up.slice(11, 16)}</td><td>${r.hours}h</td><td class="how">${esc(r.how)}${r.ringFrom ? '' : ''}</td></tr>`).join('')

  const afk = v.afk ? (v.afk.afk ? `離れている（${ago(v.afk.since, n)}から）` : 'さわっている') : '<span class="warn">読めない（ActivityWatch が動いていない？）</span>'
  const phone = v.phone ? `${{ home: '家に着いた', away: '家を出た', bed: '睡眠モードになった' }[v.phone.e]}（${when(v.phone.at, n)}）` : '<span class="dim">まだ届いていない（下の設定をすると、出かけているのが分かる）</span>'
  const sig = [
    ['PC', afk], ['VR', v.vr ? '動いている' : 'なし'],
    ['カメラ', `明るさ ${Math.round(v.bright)}（${v.bright < 45 ? '暗い' : '明かりがついている'}）・最後に顔: ${ago(v.face, n)}`],
    ['声', `最後に名前を呼ばれた: ${ago(v.talk, n)}`],
    ['スタックちゃん', v.connected ? 'つながっている' : '<span class="warn">つながっていない（鳴らせない）</span>'],
    ['スマホ', phone], ['明かり', esc(v.lights)],
  ].map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('')

  const k = encodeURIComponent(key)
  const setup = isLocal ? `<section><h2>スマホの設定（この PC で開いたときだけ出る）</h2>
    <p>iPhone の「ショートカット」→ オートメーション で、次の 3 つを作り、それぞれ「URL の内容を取得」に下の URL を入れる（「すぐに実行」にする）。iPhone の Tailscale をつないでおく。</p>
    ${base ? `<ul class="urls">
      <li>「家に着いたとき」<code>${base}/phone?e=home&amp;k=${k}</code></li>
      <li>「家を出たとき」<code>${base}/phone?e=away&amp;k=${k}</code></li>
      <li>「睡眠集中モードがオンになったとき」<code>${base}/phone?e=bed&amp;k=${k}</code></li>
      <li>このページ（ホーム画面に追加すると便利）<code>${base}/sleep/view?k=${k}</code></li>
    </ul>` : '<p class="warn">Tailscale の IP が見つからない</p>'}
    <p class="dim">URL の k= は合言葉。ほかの人に見せない。</p></section>` : ''

  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>スタックちゃんの眠り</title><style>
:root{color-scheme:dark;--bg:#12100e;--card:#1c1916;--line:#2c2723;--fg:#e8dfd3;--dim:#8a8177;--accent:#e0a458;--warn:#e07a5f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif}
main{max-width:640px;margin:0 auto;padding:16px}h1{font-size:13px;color:var(--dim);font-weight:500;margin:4px 0 12px;letter-spacing:.05em}
h2{font-size:13px;color:var(--dim);font-weight:600;margin:0 0 10px}section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:12px}
.big{font-size:28px;font-weight:700}.ring{color:var(--accent)}p{margin:6px 0}.note{color:var(--accent)}.warn{color:var(--warn)}.dim{color:var(--dim)}
.wake{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-top:10px}.wake span{color:var(--dim)}.wake b{font-size:40px;font-variant-numeric:tabular-nums;color:var(--accent)}.wake small{color:var(--dim);flex-basis:100%}
.btns{display:flex;flex-wrap:wrap;gap:8px}button,input{font:inherit;color:var(--fg);background:#28231e;border:1px solid var(--line);border-radius:10px;padding:10px 14px}
button{cursor:pointer}button.main{background:var(--accent);color:#1a1510;border:0;font-weight:700}input[type=time]{padding:9px 10px}
table{width:100%;border-collapse:collapse;font-size:13px}th{color:var(--dim);font-weight:500;text-align:left;white-space:nowrap;padding:5px 10px 5px 0;vertical-align:top}td{padding:5px 6px 5px 0;vertical-align:middle}
.tl{position:relative;width:45%;height:18px;background:repeating-linear-gradient(90deg,transparent 0,transparent calc(25% - 1px),var(--line) calc(25% - 1px),var(--line) 25%)}
.tl i{position:absolute;top:4px;height:10px;border-radius:5px;background:var(--accent);opacity:.85}.axis{display:flex;justify-content:space-between;color:var(--dim);font-size:11px;margin:0 0 4px 0}
.how{color:var(--dim);font-size:12px}code{display:block;word-break:break-all;background:#0c0b0a;border-radius:8px;padding:6px 8px;margin:4px 0 8px;font-size:12px;user-select:all}
ul.urls{padding-left:18px}#msg{color:var(--accent);min-height:1.4em;margin-top:8px}
</style></head><body><main>
<h1>スタックちゃんの眠り ・ いま: ${esc(v.presence || '調べ中')} ・ ${hhmm(n)}</h1>
<section>${hero}</section>
<section><h2>操作</h2><div class="btns">
<button class="main" onclick="go({action:'bed'})">おやすみ</button>
<input type="time" id="wb" value="${esc(v.wakeBy)}"><button onclick="go({action:'wake_by',wake_by:document.getElementById('wb').value})">この時刻までに起こす</button>
<button onclick="go({action:'test'})">ためしに鳴らす</button>
${/未設定/.test(v.lights) ? '' : `<button onclick="go({action:'light_on'})">明かりをつける</button><button onclick="go({action:'light_off'})">消す</button>`}
</div><div id="msg"></div></section>
<section><h2>最近の眠り</h2>${rows ? `<div class="axis" style="margin-left:12%;width:45%"><span>12時</span><span>18</span><span>0</span><span>6</span><span>12</span></div><table>${rows}</table>` : '<p class="dim">まだ記録がない</p>'}</section>
<section><h2>手がかり</h2><table>${sig}</table></section>
${setup}
<section><h2>決まり</h2><p class="dim">寝てから ${v.rules.sleepH} 時間・昼 ${v.rules.noon} 時（寝てから ${v.rules.minH} 時間はおく）・朝の予定の ${v.rules.lead} 分前（オンラインは ${v.rules.leadOnline} 分前）のうち早い時刻に起こす。
止まるのは PC をさわるか、スタックちゃんの前で顔を見せたとき。起きて 30 分のうちに 20 分どこにも戻らなければ、二度寝とみなして起こし直す。
「おやすみ」から 15 分、言わなくても 30 分 PC・顔・声がなければ寝たとみなす（明かりがついていれば先に小さな声で聞く）。昼に寝ても同じに数える。</p></section>
</main><script>
async function go(a){const m=document.getElementById('msg');m.textContent='…';try{const r=await fetch('/sleep/do?k=${k}',{method:'POST',body:JSON.stringify(a)});const j=await r.json();m.textContent=(j.result||j.error||'').split('\\n')[0];setTimeout(()=>location.reload(),2500)}catch(e){m.textContent=e.message}}
</script></body></html>`
}
