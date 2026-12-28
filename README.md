# FM89.6 刘群音乐电台

每天把网易云歌单 [FM刘群音乐之声](https://music.163.com/playlist?id=6876152675) 整理一遍，
并把当天的主题和曲目发布成静态站点：<https://syhan.github.io/playlist-automator/>

## 三个歌单

| 角色 | 说明 |
|---|---|
| 日更 | 家人每天改描述（`YYYY/MM/DD 主题：xxx#点歌人`）并往里加歌 |
| 全收录 | 日更的曲目每天追加进来，作为总档案；当天描述也作为评论存档 |
| 精选 | 历史重复推荐次数最多的 20 首，按排名排序 |

## 每天做什么

`node automator.mjs --apply` 依次执行：

| 步骤 | 内容 |
|---|---|
| `snapshot` | 拉当日快照到 `playlists/_data/YYYYMMDD.json`（含点歌人 uid、加歌时间）<br>若与上一篇完全相同、或歌单为空 → 视为没有新一期：不写快照、不出页面 |
| `archive` | 日更曲目 → 全收录；描述存档为评论（重跑自动判重） |
| `clean` | 清空日更歌单（**在 archive 之后**，失败也不会丢数据） |
| `top` | 重算 Top20，先加后删，最后按排名 reorder |
| `post` | 生成 `_posts/YYYY-MM-DD-fm896-radio.md` + 封面拼图 `images/cover_YYYYMMDD.jpg` + 首页用的缩略图 `images/thumbs/cover_YYYYMMDD.jpg` |
| `stats` | 重算 `.stats/` 下的统计（歌曲/艺人/专辑/贡献者、`song_counts.csv`、可选 `stats.db`） |
| `page` | 用全部快照重算站点上的 `/stats/` 统计页（`lib/page.mjs`，跟着跑批自动更新） |
| `annual` | 年度报告（默认不跑；`--year 2021-2025` / `all` / `current`） |
| `monthly` | 月度报告（默认不跑；`--month 2025-03` / `2021-07..2026-11` / `all` / `current`） |
| `doctor` | 脏数据体检（`--apply` 时修复：补全缺失曲目、隔离坏快照、删空文章、重建封面、删掉内容重复的连续天只留最旧的一天） |

不加 `--apply` 就是演练：只打印计划，线上不动，本地文件照常生成。

```bash
node automator.mjs                    # 全流程演练
node automator.mjs --apply            # 全流程写入
node automator.mjs snapshot post      # 只跑指定步骤
node automator.mjs doctor --apply     # 体检并修复
node automator.mjs top --top 30       # 精选改成 Top30
```

## 依赖

- Node ≥ 20
- [`ncm-cli`](https://www.npmjs.com/package/@music163/ncm-cli)（官方 CLI，负责所有写操作）
- ImageMagick（封面拼图；缺了会自动跳过，不影响文章）
- 一份 gh-pages 工作副本：`git clone -b gh-pages <repo> playlists`

## 凭证

`ncm-cli login` 扫码一次，凭证落在：

```
~/.netease_mcp_device.json                  # deviceId（解密用，必须一起迁移）
~/.config/ncm-cli/credentials.enc.json      # appId + privateKey
~/.config/ncm-cli/tokens.enc.json           # accessToken / refreshToken
```

accessToken 只有 24 小时，`lib/auth.mjs` 会用 refreshToken 自行续期
（ncm-cli 自带的续期有 bug，见该文件注释）。

续期这一跳是跨洋请求，**偶发 0.6s 内的 `fetch failed`**（连接层被掐断，不是超时也不是
业务错误码）：2026-11-27、11-30 两次跑批都死在首次续期上，几分钟后重试即恢复。
`lib/retry.mjs` 因此做了三件事，避免「一次瞬断 = 一整天不跑」：

- 只重试可能自愈的错误（连接层、5xx、非 JSON 的 WAF 页），接口明确返回 `code≠200` 不重试
- 按**总时长**退避（默认 15 分钟，阶梯 3s/8s/15s/30s…），覆盖实测 4~12 分钟的抖动窗口
- 续期彻底失败但旧 token 还剩 >5 分钟时，打 warning 继续跑；只有真的没 token 可用才退出

失败时日志会带上 `cause.code`（`ENOTFOUND` / `ECONNRESET` / `UND_ERR_SOCKET` …）——
只有 `fetch failed` 三个字等于什么都没说。

## 定时任务

排期在 sisyphus（`10.0.0.200`，Mac mini 2012 / Debian 13，时区 Asia/Shanghai）本机执行，
由 Node-RED 的 inject 节点触发 [`deploy/playlist-local.sh`](deploy/playlist-local.sh)：

| 流程 | cron | 命令 |
|---|---|---|
| 工作日 21:00 歌单更新 | `0 21 * * 1-5` | `playlist-local.sh daily` |
| 每天 21:30 月度报告检查 | `30 21 * * *` | `ONLY_LAST_DAY=1 playlist-local.sh monthly` |
| 12-31 21:50 年度报告 | `50 21 31 12 *` | `playlist-local.sh annual` |

- 脚本装在 `~/.local/bin/playlist-local.sh`，直接跑工作区 `~/Workspace/playlist-automator`
  （`dada` 分支）；每次先 `git reset --hard origin/dada` 同步代码、`git reset --hard origin/gh-pages`
  同步 `playlists/` 工作副本，跑完 commit + push gh-pages
- 凭证在 `~/.config/ncm-cli/`（续期直接写回本地），Bark 地址在 `~/.config/playlist-automator.env`（600）
- 查日志：`ssh sisyphus 'journalctl --user -u nodered -n 50'`，或 Node-RED 界面 `http://10.0.0.200:1880/`
- 改完脚本要同步到机器上：

  ```bash
  scp deploy/playlist-local.sh deploy/phone-shared.py sisyphus:.local/bin/
  ```

### 手机自动化（红米 K30）

日更前，sisyphus 会先通过 WiFi adb 操作常驻充电的红米 K30（`10.0.0.168:5555`，
网易云已登录大藏藏）：

- [`deploy/phone-shared.py`](deploy/phone-shared.py)：打开歌单 → 共享者面板 → 移除除
  大藏藏 / 吼吼破喉咙外的协作者 → 邀请好友 → 复制链接 → 从剪贴板取出新的
  `sharedId` 邀请链接（链接每次复制都会变）；结束时熄屏
- 得到的链接通过 `INVITE_LINK` 环境变量交给 `lib/bark.mjs`，附在 Bark 成功通知正文里；
  没拿到链接时通知里会多一行 ⚠️。手机失败不阻塞日更
- 手机策略：平时熄屏（`stay_on_while_plugged_in=0`、`screen_off_timeout=30000`、
  `lockscreen.disabled=1`），脚本开头唤醒、结束时 `KEYCODE_SLEEP` 熄屏；网易云已加
  入 Doze 白名单
- **重启注意**：手机未 root，`adb tcpip 5555` 重启后会丢（`persist.adb.tcp.port` 写不进去），
  重启后需重新插一次 USB 执行 `adb tcpip 5555`；因此不配置自动重启

为什么不用 GitHub 的 `schedule`（实测，不是猜）：

- 这个仓库的 schedule 长期迟到 **5h17m–11h37m**（2026-11 的 19 次，均值 7.9h），
  官方文档也明说会延迟、且「some queued jobs may be dropped」
- `automator.mjs:103` 的 `day` 取「今天」（Asia/Shanghai），**没有补跑**。cron 定在
  05:00 UTC 时，延迟一旦超过 11 小时就跨过北京零点，把「明天」当成今天跑，当天歌单永远不归档
- 本机触发是准点的：21:00 CST = 13:00 UTC，跑的时候 `day` 一定是当天

跑完推一条 [Bark](https://github.com/Finb/Bark) 通知到手机：成功发当天摘要（主题、几首、全收录加了几首），
点开直达当天歌单 <https://music.163.com/playlist?id=6876152675>；失败发错误和出错的步骤，
并带 `level=timeSensitive`（会穿透专注模式）。

两台设备分两种收法，都放在 `~/.config/playlist-automator.env`：

| 变量 | 什么时候推 |
|-|-|
| `BARK_URL_ALWAYS` | 不管成败都推 —— 这台收全部 |
| `BARK_URL_ON_SUCCESS` | 只在跑成功时推 —— 这台只收好消息 |

一个变量里塞多条网址（逗号或换行分隔）就多推几台，加设备不用改代码。
通知失败不会让跑批变红（只出一条 warning）——已经跑成的流水线不该被一条推送拖下水。
跑批本身的摘要写在 `RUN_SUMMARY`（默认 `/tmp/playlist-automator-run.json`），`lib/bark.mjs` 读它拼文案。

### GitHub Actions（手工兜底）

`.github/workflows/{timer,monthly,annual}.yml` 保留 `workflow_dispatch`，不再有 cron，
只作手工兜底：

```bash
gh workflow run timer.yml --repo syhan/playlist-automator -f dry_run=true  # 演练一次
gh secret set BARK_URL_ALWAYS     -e job --repo syhan/playlist-automator   # 粘贴 https://api.day.app/<key>
gh secret set BARK_URL_ON_SUCCESS -e job --repo syhan/playlist-automator
```

> 这份 workflow 只存在于 `main`（`workflow_dispatch` 也要求文件在默认分支上），
> 而代码在 `dada`（workflow 里用 `ref: dada` 取代码）。改 workflow 要切到 `main` 改，
> 改在 `dada` 上不会生效。

兜底跑批做的事：

- 凭证来自 environment `job` 的三个 secret：`NCM_DEVICE` / `NCM_CREDENTIALS` / `NCM_TOKENS`（base64 的原始文件）
- 续期后的 `tokens.enc.json` 通过 Actions cache 传给下一次运行；**只有真的换到新 token 才存**，
  否则残留的过期 token 会被换个 key 再存一份，restore-keys 取最新的那张反而把好的覆盖掉
- `workflow_dispatch` 支持 `dry_run`（只演练）、`force_refresh`（强制续期）和 `invite_link`

## 站点

### 统计页 `/stats/`

`node automator.mjs page` 生成的单页数据报告（不经过主题，自带样式），内容：

- 月度收录量（含断档标注）、重复度分布、Top 艺人 / 点歌人、Top 专辑、发行年代、
  曲风、按年月的记录覆盖率
- 页面由 `lib/page.mjs` 从 `playlists/_data/*.json` 现算，每次跑批都会重写
  `playlists/stats/index.html`，不需要手工维护数字
- 曲风来自 `config/genres.json`（艺人 → iTunes `primaryGenreName` 的缓存）。
  没有标注的艺人计入「未标注」，覆盖率会写在图下面；想提高覆盖率就往这个文件里补条目

### 年度报告 `/annual/`

`node automator.mjs annual --year 2021-2025` 生成的年度页（每年一页 + 索引页），
内容：六个年度亮点（年度歌曲/艺人/点歌人/最热闹的一天/年度回归/新面孔或年度专辑）、
月度节奏、金曲 Top10 + 全年歌单主题、艺人/点歌人 Top10、曲风与年代。

- 由单独的 `.github/workflows/annual.yml` 跑，**不跟每日跑批**，只在每年 12 月底由
  177 上的 `playlist-annual.timer`（12-31 21:30）触发
- 只读 gh-pages 里的快照，不需要 ncm-cli 凭证；手工补跑：
  `gh workflow run annual.yml --repo syhan/playlist-automator -f years=2021-2025`
- `annual` 不在默认步骤里：`node automator.mjs all` 不会包含它
- 12 月 31 日那天 21:30 先跑月报、21:50 再跑年报（月报页要挂进年度页，顺序不能反）

### 月度报告 `/annual/<年>/<月>/`

挂在年度页下面（年度页的「月报」区列出已生成的月份）。内容：四个月度亮点（月度歌曲 / 月度艺人 /
月度点歌人 / 最热闹的一天）、当月每天的收录数、金曲 Top8 + 当月主题、艺人/点歌人 Top8、曲风与年代。

- `.github/workflows/monthly.yml`：`workflow_dispatch`，`month` 参数留空 = 当前月
- 177 上 `playlist-monthly.timer` 每天 21:30 跑一次，`ONLY_LAST_DAY=1` 让脚本只在
  「明天是 1 号」时才真的 dispatch（systemd 没有"每月最后一天"的日历表达）
- 本地补跑：`node automator.mjs monthly --month all`（会在当前月份之前的所有月份生成页面，
  并回写对应年份的年度页）

### 首页

首页有两种看法，顶栏左上角切换（会记住选择，`#coverflow` 可直接深链到封面流）：

- **墙**（默认）：一天一块方形瓦片，用当日专辑封面拼图的缩略图，铺满整屏，
  3 列到 21 列自适应；顶栏可跳年份、可切三档密度
- **封面流**：像 iPod 那样一叠封面横向翻，左右方向键 / 拖动 / 滚轮 / 底部滑杆 / 随机，
  回车或点中间那张打开当天。从墙上切过去时会自动定位到你正在看的那一天

封面流用原图（380px），墙用 220px 缩略图；样式在 `assets/mosaic.css`，交互在 `assets/coverflow.js`，
数据直接从墙的 DOM 里读，不额外传 JSON。节目页仍是 pages-themes/minimal 的样式。

## 为什么读快照不用 ncm-cli

开放平台的 `playlist tracks` 不返回 `trackIds[].uid`（点歌人），也不返回加歌时间。
所以快照走匿名 Web 接口 `music.163.com/api/v6/playlist/detail`（不需要登录、不会过期），
ncm-cli 只负责写操作（增删曲目、改描述、发评论、reorder）。

## 目录

```
automator.mjs        入口
lib/auth.mjs         accessToken 续期（自己签名，绕过 ncm-cli 的 bug）
lib/keystore.mjs     凭证文件的加解密读写
lib/ncm.mjs          ncm-cli 封装（分页、重试、错误校验）
lib/webapi.mjs       匿名 Web API（快照 / 昵称 / 歌曲详情）
lib/aggregate.mjs    历史聚合、描述解析
lib/post.mjs         文章 + 封面拼图
lib/stats.mjs        统计产物
lib/doctor.mjs       脏数据体检与修复
config/playlists.json  三个歌单的数字 ID + 加密 ID、TopN、时区
playlists/           gh-pages 工作副本（gitignore）
```
