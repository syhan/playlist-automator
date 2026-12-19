/**
 * 站点统计页 / 年度报告共用的图形基元与版式（diagram-design 的设计系统，
 * 深色皮肤对齐首页的 #0a0a0b，珊瑚色只点 1–2 处）。
 */

export const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
export const fmt = (n) => Number(n).toLocaleString('en-US')

/** 归一化文本：全角/半角、不换行空格、多余空白 */
export const normText = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim()

/** 歌曲身份：同名 + 同主唱艺人（同一首歌的不同 id/版本合并成一首） */
export const songKey = (name, primaryArtist = '') => `${normText(name)}\u0000${normText(primaryArtist)}`

/**
 * 网易云里同一个 track/artist/album 的 id 会返回不同的名字变体
 * （达达 / 达达乐队、NBSP 空格、大小写……）。这里按「出现次数最多的名字」定一个基准名，
 * 再用它做跨 id 的合并与排序。
 */
export function buildCanon(days) {
  const songTally = new Map()
  const artistTally = new Map()
  const albumTally = new Map()
  const bump = (m, id, v) => {
    let t = m.get(id)
    if (!t) {
      t = new Map()
      m.set(id, t)
    }
    t.set(v, (t.get(v) ?? 0) + 1)
  }
  for (const { playlist } of days) {
    for (const t of playlist.tracks ?? []) {
      const name = normText(t.name)
      const artist = normText(t.ar?.[0]?.name)
      bump(songTally, t.id, `${name}\u0001${artist}`)
      for (const a of t.ar ?? []) if (a?.id != null) bump(artistTally, String(a.id), normText(a.name))
      if (t.al?.id != null) bump(albumTally, String(t.al.id), normText(t.al.name))
    }
  }
  const modeOf = (tally) => {
    const out = new Map()
    for (const [id, m] of tally) {
      let best = ''
      let bestN = -1
      for (const [k, c] of m) {
        if (c > bestN) {
          best = k
          bestN = c
        }
      }
      out.set(id, best)
    }
    return out
  }
  const songMode = modeOf(songTally)
  const songs = new Map()
  for (const [id, v] of songMode) {
    const [name, artist] = v.split('\u0001')
    songs.set(id, { name, artist, key: songKey(name, artist) })
  }
  const artistMode = modeOf(artistTally)
  const albumMode = modeOf(albumTally)
  return {
    song(id, fallbackName, fallbackArtist) {
      return songs.get(id) ?? { name: normText(fallbackName), artist: normText(fallbackArtist), key: songKey(fallbackName, fallbackArtist) }
    },
    artist(id, fallbackName) {
      return artistMode.get(String(id)) ?? normText(fallbackName)
    },
    album(id, fallbackName) {
      return albumMode.get(String(id)) ?? normText(fallbackName)
    },
    artistNames(ar) {
      return (ar ?? []).map((a) => this.artist(a?.id, a?.name)).filter(Boolean)
    },
  }
}

export const C = {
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
export const SERIF = `'Songti SC','Noto Serif CJK SC','Source Han Serif SC',Georgia,serif`
export const MONO = `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`
export const SANS = `ui-sans-serif,-apple-system,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif`

// ---------------------------------------------------------------- 数据整形

export function monthKey(day) {
  return day.slice(0, 6)
}

export const iso = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
export const atMidnight = (d) => new Date(`${iso(d)}T00:00:00Z`)

export function monthRange(from, to) {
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


// ---------------------------------------------------------------- 版式

// ---------------------------------------------------------------- 图形基元

export const svgOpen = (slug, title, desc, w, h) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${slug}-t ${slug}-d" preserveAspectRatio="xMinYMin meet">
  <title id="${slug}-t">${esc(title)}</title>
  <desc id="${slug}-d">${esc(desc)}</desc>`

export const wrap = (svg, w) => `<div class="scroll${w > 480 ? ' wide' : ''}" style="--minw:${w}px">${svg}</div>`

export const clip = (name, labelW) => {
  const max = Math.max(4, Math.floor((labelW - 8) / 12.2))
  return name.length > max ? `${name.slice(0, max - 1)}…` : name
}

export function hbars(rows, { w = 840, rowH = 30, labelW = 186, pad = 6, accentFirst = false, slug = 'bars' } = {}) {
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

export function line(months, values, { w = 840, h = 240, gap = null } = {}) {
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

export function shareBar(tiers, { w = 840, h = 92, total } = {}) {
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

export function columns(rows, { w = 430, h = 230, accentLast = false, slug = 'columns' } = {}) {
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

export function coverage(perMonth, { years, w = 660 } = {}) {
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

// ---------------------------------------------------------------- 版式

export const pageCss = `
:root{--bg:${C.bg};--panel:${C.panel};--ink:${C.ink};--muted:${C.muted};--soft:${C.soft};--rule:${C.rule};--accent:${C.accent}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/1.65 ${SANS};-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:940px;margin:0 auto;padding:64px 22px 96px}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px 16px;margin-bottom:56px}
.top a{font-size:12.5px;color:var(--muted);text-decoration:none;border-bottom:1px solid var(--rule);padding-bottom:2px}
.top a:hover{color:var(--ink)}
.eyebrow{font-family:${MONO};font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--soft)}
h1{font-family:${SERIF};font-weight:400;font-size:clamp(34px,6vw,54px);line-height:1.12;margin:14px 0 18px;letter-spacing:.01em}
.lede{font-size:16.5px;color:var(--muted);max-width:100%;margin:0 0 40px}
.cards{display:flex;flex-wrap:wrap;gap:1px;background:var(--rule);border:1px solid var(--rule);margin:0 0 64px}
.card{background:var(--panel);padding:16px 14px;flex:1 1 150px;min-width:0}
.card b{display:block;font-family:${MONO};font-weight:500;font-size:24px;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.card b i{font-style:normal;font-size:12px;color:var(--soft);margin-left:3px}
.card span{font-size:11.5px;color:var(--soft)}
section{margin:0 0 72px}
h2{font-family:${SERIF};font-weight:400;font-size:26px;margin:0 0 8px}
.sub{color:var(--muted);font-size:14px;margin:0 0 22px;max-width:100%}
.panel{border:1px solid var(--rule);background:var(--panel);padding:20px 18px 14px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
.scroll svg{display:block;width:100%;min-width:0;height:auto}
.scroll.wide svg{min-width:var(--minw)}
.note{font-family:${MONO};font-size:11px;color:var(--soft);margin:10px 2px 0}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px}
footer{border-top:1px solid var(--rule);padding-top:20px;color:var(--soft);font-size:12.5px;line-height:1.75}
footer b{color:var(--muted);font-weight:600}
code{word-break:break-word}
@media(max-width:760px){.two{grid-template-columns:1fr}}
@media(max-width:640px){
  .wrap{padding:40px 16px 64px}
  .top{margin-bottom:32px}
  h1{font-size:clamp(30px,9vw,40px);margin:10px 0 14px}
  .lede{font-size:15px;margin-bottom:28px}
  h2{font-size:22px}
  .cards{margin-bottom:40px}
  .card{padding:12px 12px;flex-basis:120px}
  .card b{font-size:20px}
  section{margin-bottom:48px}
  .panel{padding:14px 12px 10px}
  .sub{margin-bottom:16px}
}
`

export function pageShell({ title, description, body, extraCss = '' }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<style>${pageCss}${extraCss}</style>
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>
`
}
