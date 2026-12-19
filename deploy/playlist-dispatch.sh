#!/usr/bin/env bash
# 触发 playlist-automator 的 timer / annual workflow，并盯住这次运行的结果。
# 默认打 timer.yml；年度报告由另一个 service 用 WF=annual.yml 调本脚本。
#
# workflow 侧没有 cron，排期全靠这个 systemd timer（工作日 21:00 CST）。
#
# 为什么要盯结果 + 重跑：GitHub runner 到 openncm.music.163.com 那一跳偶发
# 故障（2026-11-27、11-30 都因此整晚没跑成），几分钟后自己就好了：
#   a) 续期时 0.6s 内 fetch failed → 「登录态不可用」，该步骤在 main() 最开头；
#   b) ncm-cli 拉不到 manifest → 动态子命令全没了 → `error: unknown command`
#      （manifest 按进程加载，整个进程里任何 ncm 命令都没执行）。
# 两种情况线上都是一个字没写，所以可以安全地隔 5/10/15 分钟重新 dispatch。
# 其它失败（写歌单写到一半、部署失败）一律不重跑，避免重复写入。
#
# 断网的长时间重试：2026-12-17 21:00，177 那条代理线路整段不可用（TLS 直接被断），
# 4 次/30 分钟的重试全部没等到恢复，当天整晚没跑。所以重试跨度拉到 6 次/80 分钟；
# 每次触发前还会用 mihomo 的 API 当场复检一遍线路（见 --recheck）。
set -euo pipefail

REPO=syhan/playlist-automator
WF=${WF:-timer.yml}                     # 可用环境变量覆盖（年度报告用 annual.yml）
REF=main
TOKEN_FILE=$HOME/.config/playlist-automator.token
API=https://api.github.com

MAX_ATTEMPTS=${MAX_ATTEMPTS:-6}          # 总共最多触发几次（6 次跨度约 80 分钟）
WAITS=(300 600 900 1200 1800)            # 第 2..6 次尝试前等多久（秒），累计 80 分钟
RUN_TIMEOUT=${RUN_TIMEOUT:-2400}         # 单次运行最多盯 40 分钟
POLL=${POLL:-15}                         # 轮询间隔（秒）
PHONE_SCRIPT=${PHONE_SCRIPT:-$HOME/.local/bin/phone-shared.py}
PHONE_TIMEOUT=${PHONE_TIMEOUT:-180}
INVITE_LINK=""
DRY_RUN=false
[ "${1:-}" = "--dry-run" ] && DRY_RUN=true

log() { printf '%s %s\n' "$(date '+%F %T %Z')" "$*"; }

# ONLY_LAST_DAY=1：只有今天是当月最后一天才真的触发（月度报告的 timer 每天跑一次这条检查）
if [ "${ONLY_LAST_DAY:-}" = "1" ] && [ "$(date -d tomorrow +%d)" != "01" ]; then
  log "不是月末，跳过"; exit 0
fi
die() { log "$*"; exit 1; }

[ -r "$TOKEN_FILE" ] || die "缺少 $TOKEN_FILE"
token=$(<"$TOKEN_FILE")

api() { # api METHOD PATH
  curl -sS --max-time 30 -X "$1" \
    -H "Authorization: Bearer $token" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    -H "User-Agent: playlist-dispatch" \
    "$API$2"
}

# ---- 出网线路按需复检 ----
# mihomo 的 url-test 只在 interval 到点才重挑节点（这台配的是 86400s），线路在两次
# 探测之间坏掉就会一直打死节点 —— 2026-12-17 21:00 就是这样整晚没触发。
# 这里用 mihomo 的 API 在每次跑批前当场触发一轮全组探测（3s 左右），组会立刻
# 改选延迟最低的可用节点。平时零开销，不需要把 interval 调成一分钟。
MIHOMO_API=${MIHOMO_API:-http://127.0.0.1:9090}
MIHOMO_CFG=${MIHOMO_CFG:-$HOME/.config/mihomo/config.tun.yaml}
MIHOMO_GROUP=${MIHOMO_GROUP:-良心云}
PROBE_URL=${PROBE_URL:-https://www.gstatic.com/generate_204}

urlenc() { printf '%s' "$1" | jq -sRr @uri; }

mihomo_recheck() { # 任何失败都只打日志，不影响跑批
  local sec json now kind res alive sel
  [ -r "$MIHOMO_CFG" ] || { log "没有 $MIHOMO_CFG，跳过线路复检"; return 0; }
  sec=$(awk '/^secret:/{print $2; exit}' "$MIHOMO_CFG" | tr -d '"' | tr -d "'") || sec=""  # 这台没配 secret
  json=$(curl -sS --max-time 10 -H "Authorization: Bearer $sec" \
    "$MIHOMO_API/proxies" 2>/dev/null) || {
    log "mihomo API 没响应，跳过线路复检"; return 0; }
  now=$(printf '%s' "$json" |
    jq -r --arg g "$MIHOMO_GROUP" '.proxies[$g].now // ""' 2>/dev/null) || now=""
  [ -n "$now" ] || { log "mihomo 里没有 $MIHOMO_GROUP，跳过线路复检"; return 0; }
  kind=$(printf '%s' "$json" |
    jq -r --arg n "$now" '.proxies[$n].type // ""' 2>/dev/null) || kind=""
  case $kind in
    URLTest|Fallback|LoadBalance|Relay)
      res=$(curl -sS --max-time 20 -H "Authorization: Bearer $sec" \
        "$MIHOMO_API/group/$(urlenc "$now")/delay?url=$(urlenc "$PROBE_URL")&timeout=3000" 2>/dev/null) || {
        log "线路复检请求失败"; return 0; } ;;
    *)
      res=$(curl -sS --max-time 20 -H "Authorization: Bearer $sec" \
        "$MIHOMO_API/proxies/$(urlenc "$now")/delay?url=$(urlenc "$PROBE_URL")&timeout=3000" 2>/dev/null) || {
        log "线路复检请求失败"; return 0; } ;;
  esac
  if printf '%s' "$res" | jq -e 'has("message")' >/dev/null 2>&1; then
    log "线路复检失败：$(printf '%s' "$res" | jq -r '.message')"
    return 0
  fi
  if printf '%s' "$res" | jq -e 'has("delay")' >/dev/null 2>&1; then
    log "线路复检：当前节点 $now 延迟 $(printf '%s' "$res" | jq -r '.delay')ms"
    return 0
  fi
  alive=$(printf '%s' "$res" | jq '[.[] | select(type=="number")] | length' 2>/dev/null) || alive=0
  sel=$(curl -sS --max-time 10 -H "Authorization: Bearer $sec" "$MIHOMO_API/proxies" 2>/dev/null |
    jq -r --arg g "$MIHOMO_GROUP" '. as $p | $p.proxies[$g].now as $n | $p.proxies[$n].now // $n' 2>/dev/null) || sel=""
  log "线路复检：$now 里 $alive 个可用，当前选中 ${sel:-?}"
  [ "${alive:-0}" -gt 0 ] ||
    log "::warning::所有候选节点都探测失败，这次很可能连不上 GitHub"
  return 0
}

# 只复检线路，不触发跑批（修网络时用它验证，不会产生任何 run）
if [ "${1:-}" = "--recheck" ]; then
  mihomo_recheck
  exit 0
fi

dispatch() { # 成功返回 0；HTTP 失败返回 1
  local payload code tmp inputs
  inputs='{}'
  [ "$DRY_RUN" = true ] && inputs=$(jq -nc '{dry_run:"true"}')
  if [ -n "$INVITE_LINK" ]; then
    inputs=$(printf '%s' "$inputs" | jq -c --arg link "$INVITE_LINK" '. + {invite_link:$link}')
  fi
  payload=$(jq -nc --arg ref "$REF" --argjson inputs "$inputs" \
    '{ref:$ref} + (if ($inputs|length)>0 then {inputs:$inputs} else {} end)')
  tmp=$(mktemp)
  code=$(curl -sS --max-time 30 -o "$tmp" -w '%{http_code}' \
    -X POST \
    -H "Authorization: Bearer $token" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    -H "User-Agent: playlist-dispatch" \
    "$API/repos/$REPO/actions/workflows/$WF/dispatches" \
    -d "$payload" || echo 000)
  if [ "$code" != "204" ]; then
    log "触发失败 HTTP $code: $(head -c 300 "$tmp")"
    rm -f "$tmp"
    return 1
  fi
  rm -f "$tmp"
  return 0
}

# 找出本次 dispatch 产生的 run（dispatch 接口不回 id，只能按创建时间认领）
find_run() { # find_run <cutoff_epoch>
  local cutoff=$1 json id created best=0 best_at=""
  json=$(api GET "/repos/$REPO/actions/runs?event=workflow_dispatch&per_page=10")
  while read -r id created; do
    [ -n "$id" ] || continue
    [ "$(date -d "$created" +%s)" -ge "$cutoff" ] || continue
    if [ "$id" -gt "$best" ] 2>/dev/null; then
      best=$id
      best_at=$created
    fi
  done < <(printf '%s' "$json" | jq -r '.workflow_runs[]? | "\(.id) \(.created_at)"')
  [ "$best" -gt 0 ] || return 1
  printf '%s %s\n' "$best" "$best_at"
}

wait_run() { # wait_run <run_id> → 打印 conclusion
  local id=$1 deadline=$(( $(date +%s) + RUN_TIMEOUT )) json status
  while :; do
    json=$(api GET "/repos/$REPO/actions/runs/$id")
    status=$(printf '%s' "$json" | jq -r '.status // "unknown"')
    if [ "$status" = "completed" ]; then
      printf '%s' "$json" | jq -r '.conclusion // "unknown"'
      return 0
    fi
    [ "$(date +%s)" -lt "$deadline" ] || {
      log "盯了 $((RUN_TIMEOUT / 60)) 分钟仍未结束（status=$status），放弃等待"
      return 1
    }
    sleep "$POLL"
  done
}

# 失败是不是「线上什么都没写」那一类，可以安全重跑？
retryable_failure() { # retryable_failure <run_id> —— 打原因；可安全重跑返回 0
  local id=$1 zip why log_text
  zip=$(mktemp --suffix=.zip)
  if ! curl -sS --max-time 120 -L -o "$zip" \
    -H "Authorization: Bearer $token" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    -H "User-Agent: playlist-dispatch" \
    "$API/repos/$REPO/actions/runs/$id/logs"; then
    rm -f "$zip"
    log "下载日志失败，无法判断失败原因"
    return 1
  fi
  # 1) 续期时的网络抖动：一次 fetch failed 就整天不跑，重跑代价为零。
  # 2) `error: unknown command '...'`：ncm-cli 的动态子命令靠启动后异步拉
  #    manifest 注册，拉不到就整份 CLI 功能消失，commander 在派发前就拒了。
  #    manifest 是按进程加载的，所以只要出现 unknown command，这个进程里
  #    任何一条 ncm 命令都没执行 —— 没有半截写入。automator 里第一个碰 ncm
  #    的写步骤是 archive，而它的第一条命令就是读歌单。
  why=""
  log_text=$(unzip -p "$zip" 2>/dev/null | tr -d '\000')
  if printf '%s' "$log_text" | grep -q '登录态不可用'; then
    why="登录态不可用（未写入）"
  elif printf '%s' "$log_text" | grep -q "error: unknown command"; then
    why="ncm-cli manifest 没拉下来（该进程内 ncm 命令全未执行，无半截写入）"
  fi
  rm -f "$zip"
  [ -n "$why" ] && log "失败原因：$why"
  [ -n "$why" ]
}
# 工作日日更：先在手机上清理共享协作者并生成新邀请链接，随 dispatch 一起交给 workflow。
# 手机失败不阻塞日更：只是少一条邀请链接，日志里能看原因。
if [ "$WF" = "timer.yml" ] && [ "$DRY_RUN" != true ]; then
  if [ -x "$PHONE_SCRIPT" ]; then
    log "手机上清理共享协作者并生成邀请链接…"
    phone_err=$(mktemp)
    if out=$(timeout "$PHONE_TIMEOUT" "$PHONE_SCRIPT" 2>"$phone_err"); then
      link=$(printf '%s\n' "$out" | tail -n 1 | tr -d '\r')
      case $link in
        'https://y.music.163.com/m/playlist?'*) INVITE_LINK=$link ;;
        *) log "手机返回的链接格式不对，忽略: ${link:0:60}" ;;
      esac
      [ -n "$INVITE_LINK" ] && log "邀请链接已生成（长度 ${#INVITE_LINK}）"
    else
      log "手机自动化失败（继续，不带邀请链接）: $(tail -n 3 "$phone_err" 2>/dev/null | tr '\n' ' ')"
    fi
    rm -f "$phone_err"
  else
    log "缺少 $PHONE_SCRIPT，跳过手机自动化"
  fi
fi

attempt=1
while :; do
  started=$(date +%s)
  log "第 $attempt/$MAX_ATTEMPTS 次触发 $REPO $WF (ref=$REF$([ "$DRY_RUN" = true ] && echo ', dry_run'))"
  mihomo_recheck
  if ! dispatch; then
    # 触发接口自己挂了：没产生 run，等一会儿重试即可
    [ "$attempt" -lt "$MAX_ATTEMPTS" ] || die "触发连续失败，放弃"
    wait_s=${WAITS[$((attempt - 1))]:-900}
    log "${wait_s}s 后重试"; sleep "$wait_s"; attempt=$((attempt + 1)); continue
  fi

  run=""
  for _ in $(seq 1 40); do
    run=$(find_run $((started - 60)) || true)
    [ -n "$run" ] && break
    sleep "$POLL"
  done
  [ -n "$run" ] || die "触发成功但 10 分钟内没找到对应的 run"

  run_id=${run%% *}
  log "run $run_id → https://github.com/$REPO/actions/runs/$run_id"
  conclusion=$(wait_run "$run_id") || die "等待运行结束超时（$run_id）"
  log "结论：$conclusion（$(date '+%F %T')）"

  [ "$conclusion" = "success" ] && exit 0

  if retryable_failure "$run_id"; then
    log "线上未写入，可以安全重跑"
  else
    die "失败原因不是登录态问题，不自动重跑（避免重复写入），请看 $API/repos/$REPO/actions/runs/$run_id"
  fi

  [ "$attempt" -lt "$MAX_ATTEMPTS" ] || die "已尝试 $attempt 次，放弃"
  wait_s=${WAITS[$((attempt - 1))]:-900}
  log "${wait_s}s 后重试（第 $((attempt + 1))/$MAX_ATTEMPTS 次）"
  sleep "$wait_s"
  attempt=$((attempt + 1))
done
