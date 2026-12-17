#!/usr/bin/env bash
# 「跟随上游」的兜底：GitHub 对本仓库的定时经常丢（2026-12-13 连续 5 个整点都没跑），
# 由 Linux 机器定时检查，上游有新提交而 fork 还没跟上时，手动触发一次工作流。
#
# 判断：上游 flizzywine/dsh-tavern 的 main 最新提交  ≠  fork main 里 local-patches/UPSTREAM 记的提交
#       → 需要跟随。正在跑、排队中或 50 分钟内刚触发过的，不重复触发
#       （工作流失败时会按上游提交开 issue，同一提交不会重复开）。
#
# 依赖：bash、curl、jq。
# 令牌：GitHub fine-grained PAT，只授权 c0de-coffee/dsh-tavern，
#       权限 Actions: Read and write、Contents: Read-only。
#       写进 ~/.config/dsh-follow-upstream.env（chmod 600）：
#         GH_TOKEN=github_pat_xxx
#
# 手动试跑：  ./kick-follow-upstream.sh          （加 --dry-run 只看判断，不触发）
# 日志：      ~/.local/state/dsh-follow-upstream.log
#
# 定时（二选一）：
#   cron：crontab -e，加一行（每小时第 55 分，错开工作流自己的 :41）：
#     55 * * * * /path/to/kick-follow-upstream.sh
#   systemd 用户定时器：见本文件末尾的注释。
set -euo pipefail

FORK=c0de-coffee/dsh-tavern
UPSTREAM=flizzywine/dsh-tavern
WORKFLOW=follow-upstream.yml
MIN_GAP_MIN=50
ENV_FILE=${DSH_FOLLOW_ENV:-$HOME/.config/dsh-follow-upstream.env}
LOG=${DSH_FOLLOW_LOG:-$HOME/.local/state/dsh-follow-upstream.log}
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

mkdir -p "$(dirname "$LOG")"
log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG"; }

for bin in curl jq; do
  command -v "$bin" >/dev/null || { log "error: 缺少 $bin"; exit 1; }
done
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
[ -n "${GH_TOKEN:-}" ] || { log "error: 没有 GH_TOKEN（写进 $ENV_FILE）"; exit 1; }

api() { # api METHOD PATH [JSON]
  local args=(-fsS --max-time 30 -X "$1"
    -H "Authorization: Bearer $GH_TOKEN"
    -H 'Accept: application/vnd.github+json'
    -H 'X-GitHub-Api-Version: 2022-11-28')
  [ $# -ge 3 ] && args+=(-H 'Content-Type: application/json' -d "$3")
  curl "${args[@]}" "https://api.github.com$2"
}

trap 'log "error: 第 $LINENO 行失败（网络或令牌问题？）"' ERR

up=$(api GET "/repos/$UPSTREAM/commits/main" | jq -r .sha)
base=$(api GET "/repos/$FORK/contents/local-patches/UPSTREAM?ref=main" | jq -r .content | tr -d '\r\n' | base64 -d | tr -d '[:space:]')

if [ "$up" = "$base" ]; then
  log "skip: 已是最新（上游 ${up:0:9}）"
  exit 0
fi

last=$(api GET "/repos/$FORK/actions/workflows/$WORKFLOW/runs?per_page=1")
status=$(jq -r '.workflow_runs[0].status // "none"' <<<"$last")
created=$(jq -r '.workflow_runs[0].created_at // empty' <<<"$last")
age_min=99999
[ -n "$created" ] && age_min=$(( ( $(date -u +%s) - $(date -u -d "$created" +%s) ) / 60 ))

if [ "$status" != "completed" ] && [ "$status" != "none" ]; then
  log "skip: 工作流正在运行（$status，${age_min} 分钟前开始）"
  exit 0
fi
if [ "$age_min" -lt "$MIN_GAP_MIN" ]; then
  log "skip: 上次运行在 ${age_min} 分钟前，等下一轮（上游 ${up:0:9}，fork 停在 ${base:0:9}）"
  exit 0
fi

if [ "$DRY_RUN" = 1 ]; then
  log "dry-run: 需要跟随（上游 ${up:0:9}，fork 停在 ${base:0:9}，上次运行 ${age_min} 分钟前）"
  exit 0
fi
api POST "/repos/$FORK/actions/workflows/$WORKFLOW/dispatches" '{"ref":"main"}' >/dev/null
log "kicked: 上游 ${up:0:9}，fork 停在 ${base:0:9}，上次运行 ${age_min} 分钟前"

# ── systemd 用户定时器（不用 cron 时）──────────────────────────────
# ~/.config/systemd/user/dsh-follow-upstream.service
#   [Unit]
#   Description=Kick DSHT fork follow-upstream
#   [Service]
#   Type=oneshot
#   ExecStart=/path/to/kick-follow-upstream.sh
#
# ~/.config/systemd/user/dsh-follow-upstream.timer
#   [Unit]
#   Description=Hourly DSHT fork follow-upstream check
#   [Timer]
#   OnCalendar=*-*-* *:55:00
#   Persistent=true
#   [Install]
#   WantedBy=timers.target
#
# 启用：systemctl --user daemon-reload
#       systemctl --user enable --now dsh-follow-upstream.timer
#       loginctl enable-linger "$USER"     # 没登录时也跑
