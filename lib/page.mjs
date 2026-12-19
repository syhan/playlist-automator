/**
 * 统计页（gh-pages 上的 /stats/）。
 *
 * 数据全部来自 playlists/_data/*.json（每日快照），不额外请求网络；
 * 曲风来自 config/genres.json（人工/外部标注的缓存，见 README）。
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  fmt,
  iso,
  atMidnight,
  monthKey,
  monthRange,
  hbars,
  line,
  shareBar,
  columns,
  coverage,
  pageShell,
  buildCanon,
} from './viz.mjs'

function shape(days) {
  const canon = buildCanon(days)
  const perDay = new Map()
  const perMonth = new Map()
  const daySet = new Set()
  const songs = new Map() // key -> { id, name, artists, album, publishTime, count }
  const artists = new Map()
  const albums = new Map()
  const contributors = new Map()
  let seconds = 0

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
      const info = canon.song(t.id, t.name, t.ar?.[0]?.name)
      const names = canon.artistNames(t.ar)
      const album = canon.album(t.al?.id, t.al?.name)
      const rec =
        songs.get(info.key) ??
        { id: t.id, name: info.name, artists: names, album, publishTime: t.publishTime ?? 0, count: 0 }
      rec.count += 1
      songs.set(info.key, rec)
      for (const a of names) artists.set(a, (artists.get(a) ?? 0) + 1)
      if (album) albums.set(album, (albums.get(album) ?? 0) + 1)
      if (tid.uid != null) contributors.set(tid.uid, (contributors.get(tid.uid) ?? 0) + 1)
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
  for (const t of songs.values()) repeat.set(t.count, (repeat.get(t.count) ?? 0) + 1)
  const onceSongs = repeat.get(1) ?? 0
  const onceAlbums = [...albums.values()].filter((c) => c === 1).length
  const plays = [...songs.values()].reduce((sum, t) => sum + t.count, 0)

  const decades = new Map()
  for (const t of songs.values()) {
    const pt = t.publishTime
    const label = pt ? `${Math.floor(new Date(pt).getUTCFullYear() / 10) * 10}s` : '未知'
    decades.set(label, (decades.get(label) ?? 0) + t.count)
  }

  const spanDays = Math.round((atMidnight(last) - atMidnight(first)) / 86400000) + 1

  return {
    perDay,
    perMonth,
    seconds,
    months,
    dayList,
    daySet,
    first,
    last,
    spanDays,
    repeat,
    onceSongs,
    onceAlbums,
    plays,
    artists,
    albums,
    contributors,
    tracks: songs,
    decades,
    longest,
  }
}

// ---------------------------------------------------------------- 页面

export function writeStatsPage(workDir, days, { log = console.log, genreFile = null, names = new Map() } = {}) {
  const s = shape(days)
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

  const body = `  <div class="top">
    <span class="eyebrow">FM89.6 · 数据</span>
    <a href="../annual/">年度报告</a>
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
    同一天重复添加只算一次；同一首歌的不同版本（不同 track id）按「歌名 + 主唱艺人」合并成一首；
    「点歌人」取快照里每首歌的添加者 uid，重名以昵称为准。<br>
    <b>注意</b>：快照是逐日抓的，停更的日子没有数据，图上按空档处理，不插值。<br>
    <b>更新</b>：每天跑批后由 <code>lib/page.mjs</code> 重新生成这一页。
  </footer>`

  const html = pageShell({
    title: '数据 · FM89.6 刘群音乐电台',
    description: '五年歌单的统计：收录 7,000 多次、4,000 多首歌，以及谁在点、点在什么时候。',
    body,
  })

  const dir = path.join(workDir, 'stats')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'index.html')
  fs.writeFileSync(file, html)
  log(`  ✓ ${path.relative(process.cwd(), file)}`)
  return file
}
