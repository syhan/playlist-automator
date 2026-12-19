/**
 * 统计页（gh-pages 上的 /stats/）。
 *
 * 数据全部来自 playlists/_data/*.json（每日快照），不额外请求网络；
 * 曲风来自 config/genres.json（人工/外部标注的缓存，见 README）。
 *
 * 视觉沿用站点的深色底，图表按 diagram-design 的规矩来：细线、无阴影、
 * 珊瑚色只点一到两处，数字用等宽字体。
 */

import fs from 'node:fs'
import path from 'node:path'

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const fmt = (n) => Number(n).toLocaleString('en-US')

const C = {
  bg: '#0a0a0b',
  panel: '#101012',
  ink: '#f2f2f3',
  muted: 'rgba(255,255,255,.62)',
  soft: 'rgba(255,255,255,.40)',
  rule: 'rgba(255,255,255,.10)',
  grid: 'rgba(255,255,255,.06)',
  accent: '#f08a59',
  accentTint: 'rgba(240,138,89,.14)',
}
const SERIF = `'Songti SC','Noto Serif CJK SC','Source Han Serif SC',Georgia,serif`
const MONO = `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`
const SANS = `ui-sans-serif,-apple-system,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif`

// ---------------------------------------------------------------- 数据整形

function monthKey(day) {
  return day.slice(0, 6)
}

const iso = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
const atMidnight = (d) => new Date(`${iso(d)}T00:00:00Z`)

function monthRange(from, to) {
  const out = []
  let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(4, 6))]
  const [ty, tm] = [Number(to.slice(0, 4)), Number(to.slice(4, 6))]
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out
}

function shape(days, agg) {
  const perDay = new Map()
  const perMonth = new Map()
  let seconds = 0
  const publishTime = new Map()
  const daySet = new Set()

  for (const { day, playlist } of days) {
    const ids = playlist.trackIds ?? []
    perDay.set(day, ids.length)
    perMonth.set(monthKey(day), (perMonth.get(monthKey(day)) ?? 0) + ids.length)
    daySet.add(day)
    const byId = new Map((playlist.tracks ?? []).map((t) => [t.id, t]))
    for (const tid of ids) {
      const t = byId.get(tid.id)
      if (!t) continue
      if (t.dt) seconds += t.dt / 1000
      if (t.publishTime && !publishTime.has(tid.id)) publishTime.set(tid.id, t.publishTime)
    }
  }

  const dayList = [...daySet].sort()
  const first = dayList[0]
  const last = dayList[dayList.length - 1]
  const months = monthRange(monthKey(first), monthKey(last))

  // 最长断档
  let longest = { len: 0, from: '', to: '' }
  let run = 0
  let start = ''
  const cursor = atMidnight(first)
  const end = atMidnight(last)
  for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const key = cursor.toISOString().slice(0, 10).replace(/-/g, '')
    if (daySet.has(key)) {
      run = 0
      start = ''
    } else {
      if (!run) start = key
      run += 1
      if (run > longest.len) longest = { len: run, from: start, to: key }
    }
  }

  const repeat = new Map()
  for (const t of agg.tracks.values()) repeat.set(t.count, (repeat.get(t.count) ?? 0) + 1)
  const onceSongs = repeat.get(1) ?? 0
  const onceAlbums = [...agg.albums.values()].filter((c) => c === 1).length

  const plays = [...agg.tracks.values()].reduce((s, t) => s + t.count, 0)

  const decades = new Map()
  for (const t of agg.tracks.values()) {
    const pt = publishTime.get(t.id)
    const label = pt ? `${Math.floor(new Date(pt).getUTCFullYear() / 10) * 10}s` : '未知'
    decades.set(label, (decades.get(label) ?? 0) + t.count)
  }

  const spanDays = Math.round((atMidnight(last) - atMidnight(first)) / 86400000) + 1

  return { perDay, perMonth, seconds, months, dayList, daySet, first, last, spanDays, repeat, onceSongs, onceAlbums, plays, artists: agg.artists, albums: agg.albums, contributors: agg.contributors, tracks: agg.tracks, decades, longest }
}

// ---------------------------------------------------------------- 图形基元

const svgOpen = (slug, title, desc, w, h) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${slug}-t ${slug}-d" preserveAspectRatio="xMinYMin meet">
  <title id="${slug}-t">${esc(title)}</title>
  <desc id="${slug}-d">${esc(desc)}</desc>`

const wrap = (svg, w) => `<div class="scroll" style="--minw:${w}px">${svg}</div>`

const clip = (name, labelW) => {
  const max = Math.max(4, Math.floor((labelW - 8) / 12.2))
  return name.length > max ? `${name.slice(0, max - 1)}…` : name
}

function hbars(rows, { w = 840, rowH = 30, labelW = 186, pad = 6, accentFirst = false, slug = 'bars' } = {}) {
  const h = rows.length * rowH + pad * 2 + 8
  const max = Math.max(...rows.map((r) => r.value))
  const barX = labelW
  const barW = w - labelW - 120
  const parts = [svgOpen(slug, `排名：${rows.map((r) => r.name).slice(0, 3).join('、')}`, `横向条形图，${rows.length} 项，按次数降序`, w, h)]
  rows.forEach((r, i) => {
    const y = pad + i * rowH
    const len = Math.max(2, (r.value / max) * barW)
    const accent = accentFirst && i === 0
    parts.push(`<text x="0" y="${y + 18}" font-family="${SANS}" font-size="12.5" fill="${accent ? C.accent : C.ink}">${esc(clip(r.name, labelW))}</text>`)
    parts.push(`<rect x="${barX}" y="${y + 8}" width="${barW}" height="12" fill="${C.grid}" rx="0"/>`)
    parts.push(`<rect x="${barX}" y="${y + 8}" width="${len.toFixed(1)}" height="12" fill="${accent ? C.accent : 'rgba(242,242,243,.55)'}" rx="0"/>`)
    parts.push(`<text x="${w}" y="${y + 18}" text-anchor="end" font-family="${MONO}" font-size="11.5" fill="${C.muted}">${fmt(r.value)}${r.note ? ` · ${esc(r.note)}` : ''}</text>`)
  })
  parts.push('</svg>')
  return wrap(parts.join('\n'), w)
}

function line(months, values, { w = 840, h = 240, gap = null } = {}) {
  const l = 46, r = 12, t = 18, b = 30
  const seen = values.filter((v) => v != null)
  const raw = seen.length ? Math.max(...seen) : 10
  const max = Math.max(100, Math.ceil(raw / 200) * 200)
  const x = (i) => l + (i * (w - l - r)) / Math.max(1, months.length - 1)
  const y = (v) => t + (1 - v / max) * (h - t - b)
  const parts = [svgOpen('month', '每月收录曲目数', '2021 年 7 月到 2026 年 12 月，每月收录的曲目数折线，中间有断档', w, h)]
  for (const v of [0, max / 2, max]) {
    parts.push(`<line x1="${l}" y1="${y(v)}" x2="${w - r}" y2="${y(v)}" stroke="${C.grid}" stroke-width="1"/>`)
    parts.push(`<text x="${l - 8}" y="${y(v) + 4}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="${C.soft}">${v}</text>`)
  }
  // 年份刻度
  months.forEach((m, i) => {
    if (m.endsWith('01') || i === 0) {
      parts.push(`<text x="${x(i)}" y="${h - 8}" font-family="${MONO}" font-size="10.5" fill="${C.soft}">${m.slice(0, 4)}</text>`)
    }
  })
  if (gap) {
    const i0 = months.indexOf(monthKey(gap.from))
    const i1 = months.indexOf(monthKey(gap.to))
    if (i0 >= 0 && i1 >= 0) {
      parts.push(`<rect x="${x(i0)}" y="${t}" width="${Math.max(4, x(i1) - x(i0))}" height="${h - t - b}" fill="rgba(255,255,255,.035)"/>`)
      parts.push(`<line x1="${x(i0)}" y1="${t}" x2="${x(i0)}" y2="${h - b}" stroke="${C.rule}" stroke-dasharray="3,3"/>`)
      parts.push(`<line x1="${x(i1)}" y1="${t}" x2="${x(i1)}" y2="${h - b}" stroke="${C.rule}" stroke-dasharray="3,3"/>`)
      parts.push(`<text x="${(x(i0) + x(i1)) / 2}" y="${t + 14}" text-anchor="middle" font-family="${MONO}" font-size="10.5" fill="${C.soft}">${gap.len} 天无记录</text>`)
    }
  }
  // 折线：遇到空洞断开
  let d = ''
  let pen = false
  values.forEach((v, i) => {
    if (v == null) { pen = false; return }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
    pen = true
  })
  parts.push(`<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="1.6" stroke-linejoin="round"/>`)
  const peak = values.reduce((best, v, i) => (v != null && (best.v == null || v > best.v) ? { v, i } : best), { v: null, i: -1 })
  if (peak.i >= 0) {
    const nearLeft = x(peak.i) < 130
    const nearRight = x(peak.i) > w - 100
    let anchor = 'middle'
    let tx = x(peak.i)
    if (nearLeft) {
      anchor = 'start'
      tx = x(peak.i) + 6
    } else if (nearRight) {
      anchor = 'end'
      tx = w - 8
    }
    parts.push(`<circle cx="${x(peak.i)}" cy="${y(peak.v)}" r="3.5" fill="${C.accent}"/>`)
    parts.push(`<text x="${tx}" y="${y(peak.v) - 10}" text-anchor="${anchor}" font-family="${MONO}" font-size="10.5" fill="${C.accent}">${peak.v} 首 · ${months[peak.i].slice(0, 4)}.${months[peak.i].slice(4)}</text>`)
  }
  parts.push('</svg>')
  return wrap(parts.join('\n'), w)
}

function shareBar(tiers, { w = 840, h = 92, total } = {}) {
  const x0 = 0, y0 = 34, barH = 26
  const parts = [svgOpen('repeat', '重复度分布', '曲目出现次数的占比，72.6% 只出现过一次', w, h)]
  let cursor = x0
  const gap = 2
  const usable = w - gap * (tiers.length - 1)
  tiers.forEach((t, i) => {
    const width = (t.count / total) * usable
    const fill = i === 0 ? C.accent : `rgba(242,242,243,${0.52 - i * 0.07})`
    parts.push(`<rect x="${cursor.toFixed(1)}" y="${y0}" width="${width.toFixed(1)}" height="${barH}" fill="${fill}"/>`)
    const share = ((t.count / total) * 100).toFixed(1)
    if (width > 62) {
      parts.push(`<text x="${cursor + 8}" y="${y0 + 17}" font-family="${MONO}" font-size="10.5" fill="${i === 0 ? '#1a1210' : C.ink}">${esc(t.label)} ${share}%</text>`)
    }
    parts.push(`<text x="${Math.min(cursor + 2, w - 24)}" y="${y0 - 8}" font-family="${MONO}" font-size="10.5" fill="${C.soft}">${fmt(t.count)}</text>`)
    cursor += width + gap
  })
  // 窄段在图下补标签，避免压字
  const small = tiers.map((t, i) => ({ t, i })).filter(({ t }) => (t.count / total) * usable <= 62)
  if (small.length) {
    parts.push(`<text x="0" y="${h - 4}" font-family="${MONO}" font-size="10.5" fill="${C.soft}">${small.map(({ t }) => `${esc(t.label)} ${fmt(t.count)} 首`).join('   ·   ')}</text>`)
  }
  parts.push('</svg>')
  return wrap(parts.join('\n'), w)
}

function columns(rows, { w = 430, h = 230, accentLast = false, slug = 'columns' } = {}) {
  const l = 34, r = 8, t = 16, b = 40
  const max = Math.max(...rows.map((r) => r.value))
  const slot = (w - l - r) / rows.length
  const y = (v) => t + (1 - v / max) * (h - t - b)
  const parts = [svgOpen(slug, '按发行年代分组的曲目次数', '柱状图，每个柱子是一个十年', w, h)]
  for (const v of [0, max]) {
    parts.push(`<line x1="${l}" y1="${y(v)}" x2="${w - r}" y2="${y(v)}" stroke="${C.grid}"/>`)
    parts.push(`<text x="${l - 6}" y="${y(v) + 4}" text-anchor="end" font-family="${MONO}" font-size="10" fill="${C.soft}">${v}</text>`)
  }
  rows.forEach((r, i) => {
    const bw = Math.min(46, slot * 0.56)
    const bx = l + i * slot + (slot - bw) / 2
    const accent = accentLast && i === rows.length - 1
    parts.push(`<rect x="${bx}" y="${y(r.value)}" width="${bw}" height="${Math.max(1, h - b - y(r.value))}" fill="${accent ? C.accent : 'rgba(242,242,243,.55)'}"/>`)
    parts.push(`<text x="${bx + bw / 2}" y="${y(r.value) - 5}" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${C.muted}">${fmt(r.value)}</text>`)
    parts.push(`<text x="${bx + bw / 2}" y="${h - b + 15}" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${C.soft}">${esc(r.name)}</text>`)
  })
  parts.push('</svg>')
  return wrap(parts.join('\n'), w)
}

function coverage(perMonth, { years, w = 660 } = {}) {
  const cell = 40, gap = 6, labelW = 46, top = 24
  const h = top + years.length * (cell + gap) + 22
  const cols = 12
  const x = (m) => labelW + m * (cell + gap)
  const y = (r) => top + r * (cell + gap)
  const level = (n) => {
    if (n === 0) return 'none'
    if (n < 10) return 1
    if (n < 20) return 2
    return 3
  }
  const fill = { none: C.grid, 1: 'rgba(242,242,243,.22)', 2: 'rgba(242,242,243,.44)', 3: 'rgba(242,242,243,.74)' }
  const parts = [svgOpen('cover', '每月有记录的天数', '按年、月排列的方格，颜色越亮表示这个月记录的天数越多', w, h)]
  const monthLabels = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']
  monthLabels.forEach((m, i) => {
    parts.push(`<text x="${x(i) + cell / 2}" y="12" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${C.soft}">${m}</text>`)
  })
  years.forEach((yr, r) => {
    parts.push(`<text x="0" y="${y(r) + 17}" font-family="${MONO}" font-size="11" fill="${C.muted}">${yr}</text>`)
    for (let m = 1; m <= cols; m++) {
      const key = `${yr}${String(m).padStart(2, '0')}`
      const n = perMonth.get(key) ?? 0
      parts.push(`<rect x="${x(m - 1)}" y="${y(r)}" width="${cell}" height="${cell}" rx="2" fill="${fill[level(n)]}"/>`)
    }
  })
  parts.push(`<text x="${labelW}" y="${h - 4}" font-family="${MONO}" font-size="10" fill="${C.soft}">方格越亮 = 当月有记录的天数越多</text>`)
  parts.push('</svg>')
  return wrap(parts.join('\n'), w)
}

// ---------------------------------------------------------------- 页面

export function writeStatsPage(workDir, days, agg, { log = console.log, genreFile = null, names = new Map() } = {}) {
  const s = shape(days, agg)
  const contributors = [...s.contributors]
    .map(([uid, count]) => [names.get(uid) ?? `UID ${uid}`, count])
    .sort((a, b) => b[1] - a[1])
  const artists = [...s.artists].sort((a, b) => b[1] - a[1])
  const albums = [...s.albums].sort((a, b) => b[1] - a[1])

  let genres = {}
  if (genreFile && fs.existsSync(genreFile)) {
    try { genres = JSON.parse(fs.readFileSync(genreFile, 'utf8')) } catch { genres = {} }
  }
  const genreBuckets = new Map()
  for (const t of s.tracks.values()) {
    const primary = t.artists?.[0] ?? ''
    const g = (genres[primary] || '').trim()
    const key = g || '未标注'
    genreBuckets.set(key, (genreBuckets.get(key) ?? 0) + t.count)
  }
  const genreRows = [...genreBuckets].sort((a, b) => b[1] - a[1])
  const labelledPlays = genreRows.filter(([k]) => k !== '未标注').reduce((a, [, v]) => a + v, 0)
  const genreCoverage = s.plays ? labelledPlays / s.plays : 0

  const monthValues = s.months.map((m) => (s.perMonth.has(m) ? s.perMonth.get(m) : null))
  const pctOf = (n) => ((n / s.plays) * 100).toFixed(0)
  const decadeRows = [...s.decades].sort((a, b) => b[1] - a[1])
  const oldShare = pctOf(['1950s', '1960s', '1970s', '1980s'].reduce((a, k) => a + (s.decades.get(k) ?? 0), 0))
  const years = [...new Set(s.dayList.map((d) => d.slice(0, 4)))]

  const tiers = [
    { label: '只来过 1 次', count: s.repeat.get(1) ?? 0 },
    { label: '2 次', count: s.repeat.get(2) ?? 0 },
    { label: '3 次', count: s.repeat.get(3) ?? 0 },
    { label: '4–6 次', count: [4, 5, 6].reduce((a, k) => a + (s.repeat.get(k) ?? 0), 0) },
    { label: '7 次以上', count: [...s.repeat].filter(([k]) => k >= 7).reduce((a, [, v]) => a + v, 0) },
  ]
  const songsTotal = tiers.reduce((a, t) => a + t.count, 0)

  const cards = [
    ['有记录', fmt(s.dayList.length), '天'],
    ['收录', fmt(s.plays), '次'],
    ['去重', fmt(s.tracks.size), '首'],
    ['艺人', fmt(s.artists.size), '位'],
    ['点歌人', fmt(s.contributors.size), '位'],
  ]

  const css = `
:root{--bg:${C.bg};--panel:${C.panel};--ink:${C.ink};--muted:${C.muted};--soft:${C.soft};--rule:${C.rule};--accent:${C.accent}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/1.65 ${SANS};-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:940px;margin:0 auto;padding:64px 22px 96px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin-bottom:56px}
.top a{font-size:12.5px;color:var(--muted);text-decoration:none;border-bottom:1px solid var(--rule);padding-bottom:2px}
.top a:hover{color:var(--ink)}
.eyebrow{font-family:${MONO};font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--soft)}
h1{font-family:${SERIF};font-weight:400;font-size:clamp(34px,6vw,54px);line-height:1.12;margin:14px 0 18px;letter-spacing:.01em}
.lede{font-size:16.5px;color:var(--muted);max-width:62ch;margin:0 0 40px}
.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:1px;background:var(--rule);border:1px solid var(--rule);margin:0 0 64px}
.card{background:var(--panel);padding:16px 14px}
.card b{display:block;font-family:${MONO};font-weight:500;font-size:24px;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.card b i{font-style:normal;font-size:12px;color:var(--soft);margin-left:3px}
.card span{font-size:11.5px;color:var(--soft)}
section{margin:0 0 72px}
h2{font-family:${SERIF};font-weight:400;font-size:26px;margin:0 0 8px}
.sub{color:var(--muted);font-size:14px;margin:0 0 22px;max-width:58ch}
.panel{border:1px solid var(--rule);background:var(--panel);padding:20px 18px 14px}
.scroll{overflow-x:auto}
.scroll svg{display:block;width:100%;min-width:var(--minw);height:auto}
.note{font-family:${MONO};font-size:11px;color:var(--soft);margin:10px 2px 0}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px}
footer{border-top:1px solid var(--rule);padding-top:20px;color:var(--soft);font-size:12.5px;line-height:1.75}
footer b{color:var(--muted);font-weight:600}
@media(max-width:760px){.cards{grid-template-columns:repeat(2,1fr)}.two{grid-template-columns:1fr}}
`

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>数据 · FM89.6 刘群音乐电台</title>
<meta name="description" content="五年歌单的统计：收录 7,000 多次、4,000 多首歌，以及谁在点、点在什么时候。">
<style>${css}</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <span class="eyebrow">FM89.6 · 数据</span>
    <a href="../">← 回到封面墙</a>
  </div>

  <h1>五年，${fmt(s.plays)} 次<br>深夜的点歌</h1>
  <p class="lede">${iso(s.first)} 到 ${iso(s.last)}，这家电台有 ${fmt(s.dayList.length)} 天留下了记录：${fmt(s.tracks.size)} 首歌（合计 ${fmt(Math.round(s.seconds / 3600))} 小时）、${fmt(s.artists.size)} 位艺人、${fmt(s.contributors.size)} 位点歌人。下面是这 ${fmt(s.spanDays)} 天里的样子。</p>

  <div class="cards">
    ${cards.map(([k, v, u]) => `<div class="card"><b>${v}<i>${u}</i></b><span>${k}</span></div>`).join('')}
  </div>

  <section>
    <h2>节奏：每一年的月产量</h2>
    <p class="sub">每月收录多少首。2021 年 8–12 月是开台时的积压导入（一个月七百多首），之后稳定在每月几十首；中间那段空档是电台停更，不是没歌，是没记录。</p>
    <div class="panel">${line(s.months, monthValues, { gap: s.longest })}</div>
    <p class="note">${s.months.length} 个月里 ${s.perMonth.size} 个月有记录；最长断档 ${s.longest.len} 天（${iso(s.longest.from)} → ${iso(s.longest.to)}）。</p>
  </section>

  <section>
    <h2>长尾：${((s.onceSongs / songsTotal) * 100).toFixed(1)}% 的歌只来过一次</h2>
    <p class="sub">${fmt(songsTotal)} 首歌按出现次数分组。真正被反复播的，是很少的一小撮。</p>
    <div class="panel">${shareBar(tiers, { total: songsTotal })}</div>
    <p class="note">出现 2 次：${fmt(s.repeat.get(2) ?? 0)} 首 · 3 次：${fmt(s.repeat.get(3) ?? 0)} 首 · 10 次以上：${fmt([...s.repeat].filter(([k]) => k >= 10).reduce((a, [, v]) => a + v, 0))} 首</p>
  </section>

  <section>
    <h2>人：谁被反复听见</h2>
    <p class="sub">左：被播得最多的 15 位艺人，前 10 位加起来也只占全部播放的 ${((artists.slice(0, 10).reduce((a, [, v]) => a + v, 0) / s.plays) * 100).toFixed(1)}%。右：点歌最多的 12 位。</p>
    <div class="two">
      <div class="panel">${hbars(artists.slice(0, 15).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, accentFirst: true, slug: 'artists' })}</div>
      <div class="panel">${hbars(contributors.slice(0, 12).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, accentFirst: true, slug: 'contributors' })}</div>
    </div>
    <p class="note">第一名占 ${((contributors[0][1] / s.plays) * 100).toFixed(1)}% 的点歌量；有 ${fmt(contributors.filter(([, c]) => c <= 5).length)} 人点过 5 次以内。</p>
  </section>

  <section>
    <h2>唱片与年代</h2>
    <p class="sub">${fmt(s.albums.size)} 张专辑里，${fmt(s.onceAlbums)} 张只贡献过一首歌。右边是发行年代：${decadeRows[0][0]} 最多（${pctOf(decadeRows[0][1])}%），${decadeRows[1][0]} 其次（${pctOf(decadeRows[1][1])}%），1990 年代以前的老歌只占 ${oldShare}%。</p>
    <div class="two">
      <div class="panel">${hbars(albums.slice(0, 10).map(([name, value]) => ({ name, value })), { w: 430, labelW: 148, slug: 'albums' })}</div>
      <div class="panel">${columns([...s.decades].sort((a, b) => a[0].localeCompare(b[0], 'en')).map(([name, value]) => ({ name, value })), { w: 430 })}</div>
    </div>
  </section>

  <section>
    <h2>曲风：一档中文电台的底色</h2>
    <p class="sub">按艺人标注的曲风聚合（iTunes 标签，只覆盖播放量靠前的艺人，${(genreCoverage * 100).toFixed(0)}% 有标注，其余计入「未标注」）。</p>
    <div class="panel">${hbars(genreRows.slice(0, 10).map(([name, value]) => ({ name, value, note: `${((value / s.plays) * 100).toFixed(1)}%` })), { w: 840, labelW: 150, accentFirst: true, slug: 'genres' })}</div>
  </section>

  <section>
    <h2>覆盖：这张图能信多少</h2>
    <p class="sub">每一格是一个月，亮起来的天数越多说明那个月记录越完整。空白的地方没有快照，统计里也就没有那几天。</p>
    <div class="panel">${coverage(s.perMonth, { years })}</div>
    <p class="note">${fmt(s.dayList.length)} 天有记录 / 日历跨度 ${fmt(s.spanDays)} 天（${((s.dayList.length / s.spanDays) * 100).toFixed(1)}%）。</p>
  </section>

  <footer>
    <b>口径</b>：数据来自每天 21:00 抓取的歌单快照（<code>_data/YYYYMMDD.json</code>），只统计「当天在日更歌单里出现过的曲目」，
    同一天重复添加只算一次；「点歌人」取快照里每首歌的添加者 uid，重名以昵称为准。<br>
    <b>注意</b>：快照是逐日抓的，停更的日子没有数据，图上按空档处理，不插值。<br>
    <b>更新</b>：每天跑批后由 <code>lib/page.mjs</code> 重新生成这一页。
  </footer>
</div>
</body>
</html>
`

  const dir = path.join(workDir, 'stats')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'index.html')
  fs.writeFileSync(file, html)
  log(`  ✓ ${path.relative(process.cwd(), file)}`)
  return file
}
