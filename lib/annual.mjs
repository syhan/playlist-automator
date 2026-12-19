/**
 * 年度报告（gh-pages 上的 /annual/ 与 /annual/<年>/）。
 *
 * 和每日统计页分开：只在年底跑一次（单独的 annual workflow），
 * 也可以手工补跑：node automator.mjs annual --year 2021-2025
 *
 * 数据同样只来自 playlists/_data/*.json，不写线上歌单、不需要 ncm-cli 凭证。
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseTheme } from './aggregate.mjs'
import { esc, fmt, iso, hbars, columns, pageShell, buildCanon } from './viz.mjs'

const dayNum = (day) => {
  const d = new Date(`${iso(day)}T00:00:00Z`).getTime()
  return Math.round(d / 86400000)
}

function computeYear(allDays, year, genres, names, canon) {
  const c = canon ?? buildCanon(allDays)
  const beforeArtists = new Set()
  const lastSeenBefore = new Map()

  for (const { day, playlist } of allDays) {
    if (day >= `${year}0000`) continue
    const byId = new Map((playlist.tracks ?? []).map((t) => [t.id, t]))
    for (const tid of playlist.trackIds ?? []) {
      const song = byId.get(tid.id)
      if (!song) continue
      lastSeenBefore.set(c.song(song.id, song.name, song.ar?.[0]?.name).key, day)
      for (const a of c.artistNames(song.ar)) beforeArtists.add(a)
    }
  }

  const trackMeta = new Map()
  const songCount = new Map()
  const firstSeenThisYear = new Map()
  const artistCount = new Map()
  const contrib = new Map()
  const alphabet = new Map()
  const monthly = Array(12).fill(0)
  const themes = []
  const perDay = []
  let plays = 0
  let seconds = 0
  let daysWithData = 0

  for (const { day, playlist } of allDays) {
    if (!day.startsWith(year)) continue
    daysWithData += 1
    const ids = playlist.trackIds ?? []
    perDay.push({ day, n: ids.length, theme: parseTheme(playlist.description).title })
    monthly[Number(day.slice(4, 6)) - 1] += ids.length
    const theme = parseTheme(playlist.description).title
    if (theme) themes.push({ day, theme })

    const byId = new Map((playlist.tracks ?? []).map((t) => [t.id, t]))
    for (const tid of ids) {
      const song = byId.get(tid.id)
      if (!song) continue
      plays += 1
      if (song.dt) seconds += song.dt / 1000
      const info = c.song(song.id, song.name, song.ar?.[0]?.name)
      const key = info.key
      const names0 = c.artistNames(song.ar)
      const album = c.album(song.al?.id, song.al?.name)
      const meta = trackMeta.get(key) ?? {
        id: tid.id,
        name: info.name,
        artists: names0,
        album,
        publishTime: song.publishTime ?? 0,
      }
      trackMeta.set(key, meta)
      songCount.set(key, (songCount.get(key) ?? 0) + 1)
      if (!firstSeenThisYear.has(key)) firstSeenThisYear.set(key, day)
      for (const a of names0) artistCount.set(a, (artistCount.get(a) ?? 0) + 1)
      if (album) alphabet.set(album, (alphabet.get(album) ?? 0) + 1)
      if (tid.uid != null) contrib.set(tid.uid, (contrib.get(tid.uid) ?? 0) + 1)
    }
  }

  const topSongs = [...songCount]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
    .map(([key, count]) => ({ ...trackMeta.get(key), count, key }))

  const topArtists = [...artistCount].sort((a, b) => b[1] - a[1])
  const topContributors = [...contrib]
    .map(([uid, count]) => [names.get(uid) ?? `UID ${uid}`, count])
    .sort((a, b) => b[1] - a[1])
  const topAlbums = [...alphabet].sort((a, b) => b[1] - a[1])

  const busiest = perDay.reduce((best, d) => (d.n > (best?.n ?? -1) ? d : best), null)

  // 年度回归：今年出现，且上一次出现离今年最近一天最远的那首
  let comeback = null
  for (const [key, firstDay] of firstSeenThisYear) {
    const prev = lastSeenBefore.get(key)
    if (!prev) continue
    const gap = dayNum(firstDay) - dayNum(prev)
    if (!comeback || gap > comeback.gap) comeback = { ...trackMeta.get(key), gap, prev, day: firstDay }
  }

  // 新面孔：艺人第一次出现就在今年
  const newArtists = [...artistCount.keys()].filter((a) => !beforeArtists.has(a))
  const newArtistExamples = newArtists
    .slice()
    .sort((a, b) => (artistCount.get(b) ?? 0) - (artistCount.get(a) ?? 0))
    .slice(0, 4)

  // 曲风 / 年代
  const genreBuckets = new Map()
  const decadeBuckets = new Map()
  for (const [key, count] of songCount) {
    const meta = trackMeta.get(key)
    const g = (genres[meta.artists?.[0] ?? ''] || '').trim() || '未标注'
    genreBuckets.set(g, (genreBuckets.get(g) ?? 0) + count)
    const decade = meta.publishTime ? `${Math.floor(new Date(meta.publishTime).getUTCFullYear() / 10) * 10}s` : '未知'
    decadeBuckets.set(decade, (decadeBuckets.get(decade) ?? 0) + count)
  }

  return {
    year,
    lastDay: perDay.reduce((m, d) => (d.day > m ? d.day : m), ''),
    days: daysWithData,
    plays,
    seconds,
    songs: songCount.size,
    artists: artistCount.size,
    contributors: contrib.size,
    topSongs,
    topArtists,
    topContributors,
    topAlbums,
    busiest,
    comeback,
    newArtists,
    newArtistExamples,
    themes,
    monthly,
    genreRows: [...genreBuckets].sort((a, b) => b[1] - a[1]),
    decadeRows: [...decadeBuckets].sort((a, b) => a[0].localeCompare(b[0], 'en')),
  }
}

// ---------------------------------------------------------------- 渲染

export const YEAR_CSS = `
.hl{display:flex;flex-wrap:wrap;gap:1px;background:var(--rule);border:1px solid var(--rule);margin:0 0 18px}
.hl div{background:var(--panel);padding:18px 16px 20px;min-height:118px;flex:1 1 230px;min-width:0}
.hl em{display:block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-style:normal;font-size:10.5px;letter-spacing:.14em;color:var(--soft);margin-bottom:10px}
.hl b{display:block;font-family:'Songti SC','Noto Serif CJK SC',Georgia,serif;font-weight:400;font-size:21px;line-height:1.25;margin-bottom:6px}
.hl span{font-size:12.5px;color:var(--muted)}
.chips{display:flex;flex-wrap:wrap;gap:6px;max-height:232px;overflow:auto}
.chip{font-size:12px;color:var(--muted);border:1px solid var(--rule);padding:4px 9px;border-radius:99px;white-space:nowrap}
.chip i{font-style:normal;font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:var(--soft);margin-left:6px}
.yearlist{list-style:none;padding:0;margin:0;border-top:1px solid var(--rule)}
.yearlist li{border-bottom:1px solid var(--rule)}
.yearlist a{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;padding:18px 2px;text-decoration:none}
.yearlist a:hover b{color:var(--accent)}
.yearlist b{font-family:'Songti SC','Noto Serif CJK SC',Georgia,serif;font-weight:400;font-size:28px;min-width:74px}
.yearlist span{font-size:13px;color:var(--muted);flex:1 1 200px;min-width:0}
.yearlist em{margin-left:auto;font-style:normal;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:var(--soft)}
.mg{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--rule);border:1px solid var(--rule)}
.mg a{display:block;background:var(--panel);padding:12px 14px;text-decoration:none}
.mg a:hover b{color:var(--accent)}
.mg b{display:block;font-family:'Songti SC','Noto Serif CJK SC',Georgia,serif;font-weight:400;font-size:19px;line-height:1.2}
.mg span{font-family:ui-monospace,Menlo,monospace;font-size:11px;color:var(--soft)}
@media(max-width:760px){.mg{grid-template-columns:repeat(2,1fr)}.hl div{flex-basis:100%}}
`

function highlightCards(y) {
  const cards = []
  const top = y.topSongs[0]
  if (top) {
    const ties = y.topSongs.filter((s) => s.count === top.count)
    cards.push({
      label: '年度歌曲',
      value: `《${top.name}》`,
      note: `${top.artists.join(' / ')} · 出现 ${top.count} 次${ties.length > 1 ? `（${ties.length} 首并列）` : ''}`,
    })
  }
  const artist = y.topArtists[0]
  if (artist) cards.push({ label: '年度艺人', value: artist[0], note: `被播 ${artist[1]} 次` })
  const who = y.topContributors[0]
  if (who) {
    cards.push({
      label: '年度点歌人',
      value: who[0],
      note: `${who[1]} 次，占全年 ${((who[1] / y.plays) * 100).toFixed(1)}%`,
    })
  }
  if (y.busiest) {
    cards.push({
      label: '最热闹的一天',
      value: iso(y.busiest.day),
      note: `${y.busiest.n} 首${y.busiest.theme ? ` · 主题「${y.busiest.theme}」` : ''}`,
    })
  }
  if (y.comeback) {
    cards.push({
      label: '年度回归',
      value: `《${y.comeback.name}》`,
      note: `上一次是 ${iso(y.comeback.prev)}，隔了 ${y.comeback.gap} 天`,
    })
  }
  if (y.newArtists.length === y.artists && y.topAlbums[0]) {
    // 第一年没有“往年”可比，“新面孔”会等于全部艺人，换成年度专辑
    cards.push({ label: '年度专辑', value: `《${y.topAlbums[0][0]}》`, note: `出现 ${y.topAlbums[0][1]} 次` })
  } else {
    cards.push({
      label: '新面孔',
      value: `${fmt(y.newArtists.length)} 位`,
      note: `例如 ${y.newArtistExamples.join('、')}${y.newArtists.length > y.newArtistExamples.length ? ' 等' : ''}，今年第一次在这张歌单里出现`,
    })
  }
  return cards
}

function renderYear(y, allYears, monthEntries = [], { partial = false, latestDay = '' } = {}) {
  const idx = allYears.indexOf(y.year)
  const prev = idx > 0 ? allYears[idx - 1] : null
  const next = idx >= 0 && idx < allYears.length - 1 ? allYears[idx + 1] : null
  const months = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'].map((m, i) => ({
    name: `${m}月`,
    value: y.monthly[i] ?? 0,
  }))

  const cards = [
    ['有记录', fmt(y.days), '天'],
    ['收录', fmt(y.plays), '次'],
    ['去重', fmt(y.songs), '首'],
    ['艺人', fmt(y.artists), '位'],
    ['点歌人', fmt(y.contributors), '位'],
  ]

  const genrePct = (v) => `${((v / y.plays) * 100).toFixed(1)}%`

  const body = `  <div class="top">
    <span class="eyebrow">FM89.6 · ${y.year} 年度报告${partial ? ' · 进行中' : ''}</span>
    <a href="../">所有年份</a>
    <a href="../../stats/">总览数据</a>
  </div>

  <h1>${y.year}<br>${fmt(y.plays)} 次点歌</h1>
  <p class="lede">${partial ? `这一年还没走完（数据截至 ${iso(latestDay || y.lastDay)}），下面是到目前为止的样子，12 月底会定稿。` : `${y.year} 年有 ${fmt(y.days)} 天留下记录，${fmt(y.songs)} 首歌、${fmt(y.artists)} 位艺人，合计约 ${fmt(Math.round(y.seconds / 3600))} 小时。下面是这一年的几个切面。`}</p>

  <div class="cards">
    ${cards.map(([k, v, u]) => `<div class="card"><b>${v}<i>${u}</i></b><span>${k}</span></div>`).join('')}
  </div>

  <section>
    <h2>年度亮点</h2>
    <p class="sub">从全年的快照里挑出来的六件事。</p>
    <div class="hl">
      ${highlightCards(y).map((c) => `<div><em>${esc(c.label)}</em><b>${esc(c.value)}</b><span>${esc(c.note)}</span></div>`).join('')}
    </div>
  </section>

  <section>
    <h2>节奏：这一年是怎么过的</h2>
    <p class="sub">每月收录的曲目数。${y.busiest ? `最密的一天是 ${iso(y.busiest.day)}，一天 ${y.busiest.n} 首。` : ''}</p>
    <div class="panel">${columns(months, { w: 840, h: 240, accentLast: false, slug: 'months' })}</div>
  </section>

  <section>
    <h2>金曲与主题</h2>
    <p class="sub">左：被播得最多的 10 首。右：这一年的歌单主题（每天改一次描述，就是每期的题目）。</p>
    <div class="two">
      <div class="panel">${hbars(y.topSongs.slice(0, 10).map((s) => ({ name: s.name, value: s.count })), { w: 430, labelW: 150, slug: 'songs', accentFirst: true })}</div>
      <div class="panel"><div class="chips">${(y.themes.length ? y.themes : [{ day: '', theme: '（这一年没有留下主题）' }]).map((t) => `<span class="chip">${esc(t.theme)}<i>${t.day ? iso(t.day).slice(5) : ''}</i></span>`).join('')}</div></div>
    </div>
  </section>

  <section>
    <h2>人：谁在听，谁在点</h2>
    <p class="sub">左：年度艺人 Top 10。右：年度点歌人 Top 10。</p>
    <div class="two">
      <div class="panel">${hbars(y.topArtists.slice(0, 10).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, slug: 'artists', accentFirst: true })}</div>
      <div class="panel">${hbars(y.topContributors.slice(0, 10).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, slug: 'contributors', accentFirst: true })}</div>
    </div>
  </section>

  <section>
    <h2>曲风与年代</h2>
    <p class="sub">左：按主唱艺人的 iTunes 标签聚合，未标注的单列。右：这些歌的发行年代。</p>
    <div class="two">
      <div class="panel">${hbars(y.genreRows.slice(0, 8).map(([name, value]) => ({ name, value, note: genrePct(value) })), { w: 430, labelW: 118, slug: 'genres', accentFirst: true })}</div>
      <div class="panel">${columns(y.decadeRows.map(([name, value]) => ({ name, value })), { w: 430, h: 230, slug: 'decades' })}</div>
    </div>
  </section>

  ${
    monthEntries.length
      ? `<section>
    <h2>月报</h2>
    <p class="sub">每个月的细账（每月最后一天生成），点进去看。</p>
    <div class="mg">
      ${monthEntries.map((m) => `<a href="./${m.m}/"><b>${Number(m.m)} 月</b><span>${fmt(m.plays)} 次 · ${m.days} 天</span></a>`).join('')}
    </div>
  </section>`
      : ''
  }

  <footer>
    <b>口径</b>：按自然年聚合 ${fmt(y.days)} 天的歌单快照；同一天重复添加只算一次；同一首歌的不同 id / 名字变体按「歌名 + 主唱艺人」合并（艺人名也按网易云 id 归一）；「点歌人」取快照里的添加者 uid。<br>
    <b>年度报告</b>：每年 12 月底单独跑一次（<code>annual</code> workflow），也可以手工补跑
    <code>node automator.mjs annual --year ${y.year}</code>。
    ${prev ? `<a href="../${prev}/">← ${prev} 年度报告</a>` : ''}
    ${next ? `<a href="../${next}/">${next} 年度报告 →</a>` : ''}
  </footer>`

  return pageShell({
    title: `${y.year} 年度报告 · FM89.6 刘群音乐电台`,
    description: `${y.year} 年 FM89.6 歌单的年度统计与亮点。`,
    body,
    extraCss: YEAR_CSS,
  })
}

export function loadGenres(genreFile) {
  if (!genreFile || !fs.existsSync(genreFile)) return {}
  try {
    return JSON.parse(fs.readFileSync(genreFile, 'utf8'))
  } catch {
    return {}
  }
}


const latestDayOf = (days) => days.reduce((m, d) => (d.day > m ? d.day : m), '')
// 年度报告只给已经结束的年份出；12-31 当天的快照出来之后（年报 21:50 跑）当年才算完成
const isCompleteYear = (year, latestDay) => latestDay.slice(0, 4) !== year || latestDay.slice(4) === '1231'

function renderYearHub(year, months) {
  const body = `  <div class="top">
    <span class="eyebrow">FM89.6 · ${year} · 月报</span>
    <a href="../">所有年份</a>
    <a href="../../stats/">总览数据</a>
  </div>

  <h1>${year} 年的月报</h1>
  <p class="lede">年度报告要等这一年结束（12 月 31 日）后才发布。在那之前，这里按月列出已经生成的月报。</p>

  ${
    months.length
      ? `<div class="mg">
    ${months.map((m) => `<a href="./${m.m}/"><b>${Number(m.m)} 月</b><span>${fmt(m.plays)} 次 · ${m.days} 天</span></a>`).join('')}
  </div>`
      : `<p class="sub">还没有月报，每月最后一天会自动生成。</p>`
  }

  <footer>
    <b>月报</b>：每月最后一天生成；<b>年度报告</b>：每年 12 月 31 日生成。
  </footer>`

  return pageShell({
    title: `${year} 年月报 · FM89.6 刘群音乐电台`,
    description: `${year} 年 FM89.6 的月度报告目录。`,
    body,
    extraCss: YEAR_CSS,
  })
}

function monthSummaries(workDir, year, days) {
  const dir = path.join(workDir, 'annual', year)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{2}$/.test(d.name) && fs.existsSync(path.join(dir, d.name, 'index.html')))
    .map((d) => d.name)
    .sort()
    .map((m) => {
      const ym = `${year}${m}`
      const md = days.filter((d) => d.day.startsWith(ym))
      return { m, days: md.length, plays: md.reduce((a, d) => a + (d.playlist.trackIds?.length ?? 0), 0) }
    })
}

/** 只重写某一年的页面（月份页生成后回写，让年度页挂上新出现的月报） */
export function writeYearPage(workDir, days, year, { genres, names, canon, log = console.log }) {
  const presentYears = [...new Set(days.map((d) => d.day.slice(0, 4)))].sort()
  if (!presentYears.includes(year)) return null
  const months = monthSummaries(workDir, year, days)
  const latestDay = latestDayOf(days)
  const dir = path.join(workDir, 'annual', year)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'index.html')
  if (isCompleteYear(year, latestDay)) {
    const y = computeYear(days, year, genres, names, canon)
    fs.writeFileSync(file, renderYear(y, presentYears, months))
    log(`  ✓ annual/${year}/index.html（月报 ${months.length} 个）`)
  } else {
    fs.writeFileSync(file, renderYearHub(year, months))
    log(`  ✓ annual/${year}/index.html（${year} 未结束，只列 ${months.length} 个月报）`)
  }
  return file
}

function renderIndex(entries, ongoing = []) {
  const body = `  <div class="top">
    <span class="eyebrow">FM89.6 · 年度报告</span>
    <a href="../stats/">总览数据</a>
    <a href="../">← 回到封面墙</a>
  </div>

  <h1>年度报告</h1>
  <p class="lede">每年 12 月底生成一次：那一年的节奏、金曲、最常被点的人，以及几个值得记住的瞬间。</p>

  <ul class="yearlist">
    ${entries
      .map(
        (e) => `<li><a href="./${e.year}/">
      <b>${e.year}</b>
      <span>${fmt(e.plays)} 次 · ${fmt(e.songs)} 首${e.topSong ? ` · 年度歌曲《${esc(e.topSong)}》` : ''}</span>
      <em>${e.days} 天</em>
    </a></li>`,
      )
      .join('\n    ')}
  </ul>
  ${
    ongoing.length
      ? `<p class="sub" style="margin-top:18px">${ongoing
          .map((o) => `${o.year} 年还没结束，年度报告 12 月 31 日发布；先看 <a href="./${o.year}/">${o.year} 年的月报</a>（${o.months} 个月）`)
          .join('；')}</p>`
      : ''
  }

  <footer>
    <b>口径</b>：每年一个页面，数据来自当年的每日歌单快照。
  </footer>`

  return pageShell({
    title: '年度报告 · FM89.6 刘群音乐电台',
    description: 'FM89.6 歌单的年度报告。',
    body,
    extraCss: YEAR_CSS,
  })
}

// ---------------------------------------------------------------- 入口

export function writeAnnualPages(workDir, days, { years = [], log = console.log, genreFile = null, names = new Map() } = {}) {
  const genres = loadGenres(genreFile)
  const presentYears = [...new Set(days.map((d) => d.day.slice(0, 4)))].sort()
  const targets = years.length ? years.filter((y) => presentYears.includes(y)) : presentYears
  const base = path.join(workDir, 'annual')
  fs.mkdirSync(base, { recursive: true })

  const latestDay = latestDayOf(days)
  const canon = buildCanon(days)
  const computed = new Map()
  for (const y of targets) {
    const months = monthSummaries(workDir, y, days)
    const dir = path.join(base, y)
    fs.mkdirSync(dir, { recursive: true })
    if (isCompleteYear(y, latestDay)) {
      const c = computeYear(days, y, genres, names, canon)
      computed.set(y, c)
      fs.writeFileSync(path.join(dir, 'index.html'), renderYear(c, targets, months))
      log(`  ✓ annual/${y}/index.html（${fmt(c.plays)} 次）`)
    } else {
      fs.writeFileSync(path.join(dir, 'index.html'), renderYearHub(y, months))
      log(`  ✓ annual/${y}/index.html（${y} 未结束，只列 ${months.length} 个月报）`)
    }
  }

  // 索引页只列已结束的年份；未结束的年份挂一个「先看月报」的提示
  const have = fs
    .readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}$/.test(d.name) && fs.existsSync(path.join(base, d.name, 'index.html')))
    .map((d) => d.name)
    .sort()
  const done = have.filter((y) => isCompleteYear(y, latestDay))
  const entries = done.map((y) => {
    const c = computed.get(y) ?? computeYear(days, y, genres, names, canon)
    return { year: y, days: c.days, plays: c.plays, songs: c.songs, topSong: c.topSongs[0]?.name ?? '' }
  })
  const ongoing = have
    .filter((y) => !isCompleteYear(y, latestDay))
    .map((y) => ({ year: y, months: monthSummaries(workDir, y, days).length }))
  fs.writeFileSync(path.join(base, 'index.html'), renderIndex(entries, ongoing))
  log(`  ✓ annual/index.html（${entries.length} 个完整年份${ongoing.length ? `，${ongoing.length} 个进行中` : ''}）`)
  return base
}
