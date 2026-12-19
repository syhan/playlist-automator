/**
 * 月度报告（gh-pages 上 /annual/<年>/<月>/，挂在年度页下面）。
 *
 * 每月最后一天单独跑一次（monthly workflow），也可以手工补跑：
 *   node automator.mjs monthly --month all          # 补所有已结束的月份
 *   node automator.mjs monthly --month 2025-03      # 指定月
 *
 * 只读 playlists/_data/*.json；写完月份页后会把所属年份的年度页重写一遍，
 * 让年度页的「月报」区把新月份挂上去。
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseTheme } from './aggregate.mjs'
import { esc, fmt, iso, hbars, columns, pageShell, buildCanon } from './viz.mjs'
import { YEAR_CSS, loadGenres, writeYearPage } from './annual.mjs'

function computeMonth(allDays, ym, genres, names, canon) {
  const c0 = canon ?? buildCanon(allDays)
  const year = ym.slice(0, 4)
  const month = Number(ym.slice(4, 6))
  const daysInMonth = new Date(Date.UTC(Number(year), month, 0)).getUTCDate()
  const daily = Array(daysInMonth).fill(0)

  // 这个月开始之前出现过的艺人，用来算「新面孔」
  const beforeArtists = new Set()
  for (const { day, playlist } of allDays) {
    if (day.slice(0, 6) >= ym) continue
    for (const t of playlist.tracks ?? []) for (const a of c0.artistNames(t.ar)) beforeArtists.add(a)
  }
  const trackMeta = new Map()
  const songCount = new Map()
  const songLast = new Map()
  const artistCount = new Map()
  const contrib = new Map()
  const themes = []
  let days = 0
  let plays = 0
  let seconds = 0

  for (const { day, playlist } of allDays) {
    if (!day.startsWith(ym)) continue
    days += 1
    const ids = playlist.trackIds ?? []
    daily[Number(day.slice(6, 8)) - 1] = ids.length
    const theme = parseTheme(playlist.description).title
    if (theme) themes.push({ day, theme })
    const byId = new Map((playlist.tracks ?? []).map((t) => [t.id, t]))
    for (const tid of ids) {
      const song = byId.get(tid.id)
      if (!song) continue
      plays += 1
      if (song.dt) seconds += song.dt / 1000
      const info = c0.song(song.id, song.name, song.ar?.[0]?.name)
      const key = info.key
      const names0 = c0.artistNames(song.ar)
      const meta = trackMeta.get(key) ?? {
        id: tid.id,
        name: info.name,
        artists: names0,
        album: c0.album(song.al?.id, song.al?.name),
        publishTime: song.publishTime ?? 0,
      }
      trackMeta.set(key, meta)
      songCount.set(key, (songCount.get(key) ?? 0) + 1)
      songLast.set(key, day)
      for (const a of names0) artistCount.set(a, (artistCount.get(a) ?? 0) + 1)
      if (tid.uid != null) contrib.set(tid.uid, (contrib.get(tid.uid) ?? 0) + 1)
    }
  }

  const topSongs = [...songCount]
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        String(songLast.get(b[0]) ?? '').localeCompare(String(songLast.get(a[0]) ?? '')) ||
        String(a[0]).localeCompare(String(b[0]), 'zh'),
    )
    .map(([key, count]) => ({ ...trackMeta.get(key), count, key }))
  const topArtists = [...artistCount].sort((a, b) => b[1] - a[1])
  const topContributors = [...contrib]
    .map(([uid, count]) => [names.get(uid) ?? `UID ${uid}`, count])
    .sort((a, b) => b[1] - a[1])

  let busiest = null
  daily.forEach((n, i) => {
    if (!busiest || n > busiest.n) {
      const day = `${ym}${String(i + 1).padStart(2, '0')}`
      const t = themes.find((x) => x.day === day)?.theme ?? ''
      busiest = { day, n, theme: t }
    }
  })

  const genreBuckets = new Map()
  const decadeBuckets = new Map()
  for (const [key, count] of songCount) {
    const meta = trackMeta.get(key)
    const g = (genres[meta.artists?.[0] ?? ''] || '').trim() || '未标注'
    genreBuckets.set(g, (genreBuckets.get(g) ?? 0) + count)
    const decade = meta.publishTime ? `${Math.floor(new Date(meta.publishTime).getUTCFullYear() / 10) * 10}s` : '未知'
    decadeBuckets.set(decade, (decadeBuckets.get(decade) ?? 0) + count)
  }

  const newArtists = [...artistCount.keys()].filter((a) => !beforeArtists.has(a))
  const newArtistExamples = newArtists.sort((a, b) => (artistCount.get(b) ?? 0) - (artistCount.get(a) ?? 0)).slice(0, 4)

  return {
    ym,
    year,
    month,
    daysInMonth,
    days,
    plays,
    seconds,
    songs: songCount.size,
    artists: artistCount.size,
    contributors: contrib.size,
    daily,
    themes,
    topSongs,
    topArtists,
    topContributors,
    busiest,
    newArtists,
    newArtistExamples,
    genreRows: [...genreBuckets].sort((a, b) => b[1] - a[1]),
    decadeRows: [...decadeBuckets].sort((a, b) => a[0].localeCompare(b[0], 'en')),
  }
}

function highlightCards(y) {
  const cards = []
  const top = y.topSongs[0]
  if (top) {
    const ties = y.topSongs.filter((s) => s.count === top.count)
    cards.push({
      label: '月度歌曲',
      value: `《${top.name}》`,
      note:
        top.count > 1
          ? `${top.artists.join(' / ')} · 出现 ${top.count} 次${ties.length > 1 ? `（${ties.length} 首并列）` : ''}`
          : `${top.artists.join(' / ')} · 本月无重复曲目，${y.songs} 首各出现 1 次`,
    })
  }
  const artist = y.topArtists[0]
  if (artist) cards.push({ label: '月度艺人', value: artist[0], note: `被播 ${artist[1]} 次` })
  const who = y.topContributors[0]
  if (who) {
    cards.push({
      label: '月度点歌人',
      value: who[0],
      note: `${who[1]} 次，占本月 ${((who[1] / y.plays) * 100).toFixed(1)}%`,
    })
  }
  if (y.busiest) {
    cards.push({
      label: '最热闹的一天',
      value: iso(y.busiest.day),
      note: `${y.busiest.n} 首${y.busiest.theme ? ` · 主题「${y.busiest.theme}」` : ''}`,
    })
  }
  cards.push({
    label: '新面孔',
    value: `${fmt(y.newArtists.length)} 位`,
    note: y.newArtists.length
      ? `例如 ${y.newArtistExamples.join('、')}${y.newArtists.length > y.newArtistExamples.length ? ' 等' : ''}，这个月第一次出现`
      : '这个月没有第一次出现的艺人',
  })
  return cards
}

function renderMonth(y, monthsAvailable) {
  const mm = String(y.month).padStart(2, '0')
  const idx = monthsAvailable.indexOf(mm)
  const prev = idx > 0 ? monthsAvailable[idx - 1] : null
  const next = idx >= 0 && idx < monthsAvailable.length - 1 ? monthsAvailable[idx + 1] : null
  const genrePct = (v) => `${((v / y.plays) * 100).toFixed(1)}%`

  const dayCols = y.daily.map((n, i) => ({ name: String(i + 1), value: n }))
  const cards = [
    ['有记录', fmt(y.days), '天'],
    ['收录', fmt(y.plays), '次'],
    ['去重', fmt(y.songs), '首'],
    ['艺人', fmt(y.artists), '位'],
    ['点歌人', fmt(y.contributors), '位'],
  ]

  const body = `  <div class="top">
    <span class="eyebrow">FM89.6 · ${y.year} 年 ${y.month} 月 · 月度报告</span>
    <a href="../">${y.year} 年度</a>
    <a href="../../">所有年份</a>
    <a href="../../../stats/">总览数据</a>
  </div>

  <h1>${y.year} 年 ${y.month} 月<br>${fmt(y.plays)} 次点歌</h1>
  <p class="lede">${y.month} 月有 ${fmt(y.days)} 天留下记录，${fmt(y.songs)} 首歌、${fmt(y.artists)} 位艺人，合计约 ${fmt(Math.round(y.seconds / 3600))} 小时。下面是这个月的几个切面。</p>

  <div class="cards">
    ${cards.map(([k, v, u]) => `<div class="card"><b>${v}<i>${u}</i></b><span>${k}</span></div>`).join('')}
  </div>

  <section>
    <h2>月度亮点</h2>
    <p class="sub">从这个月的快照里挑出来的五件事。</p>
    <div class="hl">
      ${highlightCards(y).map((c) => `<div><em>${esc(c.label)}</em><b>${esc(c.value)}</b><span>${esc(c.note)}</span></div>`).join('')}
    </div>
  </section>

  <section>
    <h2>节奏：这个月每天</h2>
    <p class="sub">每天收录的曲目数（${y.daysInMonth} 天）。${y.busiest ? `最密的一天是 ${iso(y.busiest.day)}，${y.busiest.n} 首。` : ''}</p>
    <div class="panel">${columns(dayCols, { w: 840, h: 240, slug: 'days' })}</div>
  </section>

  <section>
    <h2>金曲与主题</h2>
    <p class="sub">左：这个月被播得最多的 8 首。右：每天的歌单主题。</p>
    <div class="two">
      <div class="panel">${hbars(y.topSongs.slice(0, 8).map((s) => ({ name: s.name, value: s.count })), { w: 430, labelW: 150, slug: 'songs', accentFirst: true })}</div>
      <div class="panel"><div class="chips">${(y.themes.length ? y.themes : [{ day: '', theme: '（这个月没有留下主题）' }]).map((t) => `<span class="chip">${esc(t.theme)}<i>${t.day ? iso(t.day).slice(5) : ''}</i></span>`).join('')}</div></div>
    </div>
  </section>

  <section>
    <h2>人：这个月谁在听，谁在点</h2>
    <p class="sub">左：月度艺人 Top 8。右：月度点歌人 Top 8。</p>
    <div class="two">
      <div class="panel">${hbars(y.topArtists.slice(0, 8).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, slug: 'artists', accentFirst: true })}</div>
      <div class="panel">${hbars(y.topContributors.slice(0, 8).map(([name, value]) => ({ name, value })), { w: 430, labelW: 118, slug: 'contributors', accentFirst: true })}</div>
    </div>
  </section>

  <section>
    <h2>曲风与年代</h2>
    <p class="sub">左：按主唱艺人的 iTunes 标签聚合，未标注的单列。右：这个月这些歌的发行年代。</p>
    <div class="two">
      <div class="panel">${hbars(y.genreRows.slice(0, 6).map(([name, value]) => ({ name, value, note: genrePct(value) })), { w: 430, labelW: 118, slug: 'genres', accentFirst: true })}</div>
      <div class="panel">${columns(y.decadeRows.map(([name, value]) => ({ name, value })), { w: 430, h: 230, slug: 'decades' })}</div>
    </div>
  </section>

  <footer>
    <b>口径</b>：按自然月聚合 ${fmt(y.days)} 天的歌单快照；同一天重复添加只算一次；同一首歌的不同 id / 名字变体按「歌名 + 主唱艺人」合并（艺人名也按网易云 id 归一）；「点歌人」取快照里的添加者 uid。<br>
    <b>月报</b>：每月最后一天由 <code>monthly</code> workflow 自动生成，也可以手工补跑
    <code>node automator.mjs monthly --month ${y.year}-${mm}</code>。
    ${prev ? `<a href="../${prev}/">← ${Number(prev)} 月</a>` : ''}
    ${next ? `<a href="../${next}/">${Number(next)} 月 →</a>` : ''}
  </footer>`

  return pageShell({
    title: `${y.year} 年 ${y.month} 月月度报告 · FM89.6 刘群音乐电台`,
    description: `${y.year} 年 ${y.month} 月 FM89.6 歌单的月度统计与亮点。`,
    body,
    extraCss: YEAR_CSS,
  })
}

export function writeMonthlyPages(workDir, days, { months = [], log = console.log, genreFile = null, names = new Map() } = {}) {
  const genres = loadGenres(genreFile)
  const present = [...new Set(days.map((d) => d.day.slice(0, 6)))].sort()
  const targets = months.filter((m) => present.includes(m))
  const touchedYears = new Set()
  const canon = buildCanon(days)
  const base = path.join(workDir, 'annual')
  fs.mkdirSync(base, { recursive: true })

  for (const ym of targets) {
    const year = ym.slice(0, 4)
    const mm = ym.slice(4, 6)
    const dir = path.join(base, year, mm)
    fs.mkdirSync(dir, { recursive: true })
    const yearDir = path.join(base, year)
    const monthsAvailable = fs
      .readdirSync(yearDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{2}$/.test(d.name))
      .map((d) => d.name)
      .sort()
    const y = computeMonth(days, ym, genres, names, canon)
    fs.writeFileSync(path.join(dir, 'index.html'), renderMonth(y, monthsAvailable))
    touchedYears.add(year)
    log(`  ✓ annual/${year}/${mm}/index.html（${fmt(y.plays)} 次）`)
  }

  for (const year of [...touchedYears].sort()) writeYearPage(workDir, days, year, { genres, names, canon, log })
  return base
}
