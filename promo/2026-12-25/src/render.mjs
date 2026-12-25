// 動画を作り直す: npm i --no-save @fontsource/m-plus-rounded-1c playwright && node render.mjs（ffmpeg が要る）
// node render.mjs fig … README の図 docs/images/flow.png だけを作り直す
// node render.mjs check <フォルダー> … 1 秒ごとの絵だけを出す
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(import.meta.url)('playwright')
const page0 = new URL('video.html', import.meta.url).href, FPS = 30, WORKERS = 4
const check = process.argv[2] === 'check', dir = check ? process.argv[3] : process.argv[2] === 'fig' ? tmpdir() : mkdtempSync(`${tmpdir()}/sc-`)
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch()
const open = async () => { const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', e => { throw e }); await p.goto(page0); await p.evaluate(() => Promise.all([...document.fonts].map(f => f.load()))); return p }
if (process.argv[2] === 'fig') {
  const p = await browser.newPage({ viewport: { width: 1920, height: 810 }, deviceScaleFactor: 1.25 })
  await p.goto(page0 + '#fig'); await p.evaluate(() => document.fonts.ready)
  await p.screenshot({ path: fileURLToPath(new URL('../../../docs/images/flow.png', import.meta.url)) })
  await browser.close(); process.exit()
}
const pages = await Promise.all(Array.from({ length: WORKERS }, open))
const total = await pages[0].evaluate(() => LENGTH), n = check ? total : total * FPS, chime = await pages[0].evaluate(() => CHIME_AT)
await Promise.all(pages.map(async (p, w) => { for (let i = w; i < n; i += WORKERS) { await p.evaluate(t => render(t), check ? i + .5 : i / FPS); await p.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: check ? 80 : 96 }) } }))
await browser.close()
if (!check) {
  // 音は合図の「ピコン」だけ（server.mjs の CHIME と同じ 1047Hz 90ms → 1568Hz 160ms）
  const R = 48000, pcm = Buffer.alloc(total * R * 2), tone = (at, hz, ms) => { const m = R * ms / 1000; for (let i = 0; i < m; i++) pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / R) * .35 * Math.min(1, i / 480, (m - i) / 2400) * 32767), (Math.round(at * R) + i) * 2) }
  tone(chime, 1047, 90); tone(chime + .09, 1568, 160)
  writeFileSync(`${dir}/a.pcm`, pcm)
  const out = fileURLToPath(new URL('../stackchan-flow.mp4', import.meta.url))
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${dir}/%04d.jpg`, '-f', 's16le', '-ar', String(R), '-ac', '1', '-i', `${dir}/a.pcm`, '-vf', 'scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-shortest', out], { stdio: 'inherit' })
  rmSync(dir, { recursive: true })
}
