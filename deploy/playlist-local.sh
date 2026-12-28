#!/usr/bin/env bash
# 在 sisyphus 本机执行 playlist-automator（取代 GitHub Actions workflow + workflow_dispatch）。
#
# 用法：
#   playlist-local.sh daily [--dry-run]            # 工作日 21:00 日更（含手机邀请链接）
#   ONLY_LAST_DAY=1 playlist-local.sh monthly [--month ...]
#   playlist-local.sh annual [--year ...]
#
# 代码工作区：~/Workspace/playlist-automator（dada 分支），
# gh-pages 工作副本：~/Workspace/playlist-automator/playlists，
# 凭证在 ~/.config/ncm-cli（续期直接写回本地，不再需要 Actions secret/cache）。
# 日更跑完用 Bark 推通知（成功发摘要，失败发错误）；Bark 地址放在
# ~/.config/playlist-automator.env（600，不进公开仓库）：
#   BARK_URL_ALWAYS=https://api.day.app/<key>
#   BARK_URL_ON_SUCCESS=https://api.day.app/<key>
set -euo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"

MODE=${1:-daily}
if [ $# -gt 0 ]; then shift; fi

REPO=${REPO:-$HOME/Workspace/playlist-automator}
BRANCH=${BRANCH:-dada}
REMOTE=${REMOTE:-https://github.com/syhan/playlist-automator.git}
WORK=$REPO/playlists
SUMMARY=${RUN_SUMMARY:-/tmp/playlist-automator-run.json}
PHONE_SCRIPT=${PHONE_SCRIPT:-$HOME/.local/bin/phone-shared.py}
PHONE_TIMEOUT=${PHONE_TIMEOUT:-180}
ENV_FILE=${ENV_FILE:-$HOME/.config/playlist-automator.env}

if [ -r "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi
BARK_URL_ALWAYS=${BARK_URL_ALWAYS:-}
BARK_URL_ON_SUCCESS=${BARK_URL_ON_SUCCESS:-}

date_cst() { TZ=Asia/Shanghai date "$@"; }
log() { printf '%s %s\n' "$(date_cst '+%F %T %Z')" "$*"; }

sync_work() {
  log "同步代码：$REPO ($BRANCH)"
  git -C "$REPO" fetch -q origin "$BRANCH"
  git -C "$REPO" reset --hard -q "origin/$BRANCH"
  if [ ! -d "$WORK/.git" ]; then
    git clone -q --single-branch --branch gh-pages "$REMOTE" "$WORK"
  else
    git -C "$WORK" fetch -q origin gh-pages
    git -C "$WORK" reset --hard -q origin/gh-pages
  fi
}

publish_work() { # publish_work <label>
  local label=$1
  if [ -z "$(git -C "$WORK" status --porcelain)" ]; then
    log "gh-pages 无变化"
    return 0
  fi
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m "deploy: $(date_cst '+%F') $label"
  git -C "$WORK" push -q origin gh-pages
  log "gh-pages 已推送：deploy: $(date_cst '+%F') $label"
}

notify() { # notify <rc> [invite_link]
  local rc=$1 invite=${2:-}
  if [ "${NO_NOTIFY:-0}" = "1" ]; then return 0; fi
  if [ -z "$BARK_URL_ALWAYS$BARK_URL_ON_SUCCESS" ]; then
    log "没有配置 Bark 地址（$ENV_FILE），跳过通知"
    return 0
  fi
  (
    cd "$REPO"
    RUN_STATUS=$([ "$rc" -eq 0 ] && echo success || echo failure) \
    INVITE_LINK="$invite" \
    BARK_URL_ALWAYS="$BARK_URL_ALWAYS" \
    BARK_URL_ON_SUCCESS="$BARK_URL_ON_SUCCESS" \
      node lib/bark.mjs --summary "$SUMMARY"
  ) || true
}

run_daily() {
  local dry_run=false
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry_run=true ;;
      *) echo "未知参数: $1" >&2; exit 2 ;;
    esac
    shift
  done

  sync_work

  local invite="" errf rc=0 out link
  if [ "$dry_run" != true ]; then
    if [ -x "$PHONE_SCRIPT" ]; then
      log "手机上清理共享协作者并生成邀请链接…"
      errf=$(mktemp)
      if out=$(timeout "$PHONE_TIMEOUT" "$PHONE_SCRIPT" 2>"$errf"); then
        link=$(printf '%s\n' "$out" | tail -n 1 | tr -d '\r')
        case $link in
          'https://y.music.163.com/m/playlist?'*) invite=$link; log "邀请链接已生成（长度 ${#invite}）" ;;
          *) log "手机返回的链接格式不对，忽略: ${link:0:60}" ;;
        esac
      else
        log "手机自动化失败（继续，不带邀请链接）: $(tail -n 3 "$errf" 2>/dev/null | tr '\n' ' ')"
      fi
      rm -f "$errf"
    else
      log "缺少 $PHONE_SCRIPT，跳过手机自动化"
    fi
  fi

  rm -f "$SUMMARY"
  log "运行 automator（$([ "$dry_run" = true ] && echo dry-run || echo apply)）"
  set +e
  if [ "$dry_run" = true ]; then
    (cd "$REPO" && RUN_SUMMARY="$SUMMARY" node automator.mjs)
  else
    (cd "$REPO" && RUN_SUMMARY="$SUMMARY" node automator.mjs --apply)
  fi
  rc=$?
  set -e
  if [ "$rc" -eq 0 ] && [ "$dry_run" != true ]; then
    publish_work daily || rc=$?
  fi
  notify "$rc" "$invite"
  return "$rc"
}

run_monthly() {
  if [ "${ONLY_LAST_DAY:-}" = "1" ] && [ "$(date -d tomorrow +%d)" != "01" ]; then
    log "不是月末，跳过"
    return 0
  fi
  sync_work
  (cd "$REPO" && node automator.mjs monthly "$@")
  publish_work monthly
}

run_annual() {
  sync_work
  (cd "$REPO" && node automator.mjs annual "$@")
  publish_work annual
}

case "$MODE" in
  daily) run_daily "$@" ;;
  monthly) run_monthly "$@" ;;
  annual) run_annual "$@" ;;
  *) echo "用法: $0 {daily|monthly|annual} [args...]" >&2; exit 2 ;;
esac
