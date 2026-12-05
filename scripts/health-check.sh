#!/bin/bash
# Is the site answering? Run every minute by stella-<namespace>-health.timer
# on a server deploy (#270); the deploy copies this file to
# /usr/local/lib/stella, so the timer never runs code out of a git checkout.
#
# Checks the frontend and backend port-forwards on 127.0.0.1. A forward that
# doesn't answer has its unit restarted (kubectl can stay up pinned to a pod
# that is gone). If something is still down on two runs in a row, it alerts
# once; when everything answers again, it says so once.
#
# The alert always goes to the journal at priority err
# (journalctl -u stella-<namespace>-health) and makes the unit fail, so it
# shows in `systemctl --failed`. With STELLA_ALERT_WEBHOOK_URL set it is also
# POSTed there as {"text": "..."}, which Slack, Mattermost, Teams and Google
# Chat incoming webhooks accept.
#
# Settings (environment, set by the unit):
#   STELLA_HEALTH_FRONTEND_URL / _BACKEND_URL   what to fetch
#   STELLA_HEALTH_FRONTEND_UNIT / _BACKEND_UNIT the forward to restart
#   STELLA_HEALTH_STATE_DIR                     where the failure count lives
#   STELLA_HEALTH_NAMESPACE                     for the message
#   STELLA_HEALTH_DEPLOY_MARKER                 skip while under an hour old
#   STELLA_ALERT_WEBHOOK_URL                    optional
#   STELLA_HEALTH_SETTLE_SECONDS                wait after a restart (10)
set -uo pipefail

FRONTEND_URL="${STELLA_HEALTH_FRONTEND_URL:-http://127.0.0.1:8080/}"
BACKEND_URL="${STELLA_HEALTH_BACKEND_URL:-http://127.0.0.1:3000/health}"
FRONTEND_UNIT="${STELLA_HEALTH_FRONTEND_UNIT:-}"
BACKEND_UNIT="${STELLA_HEALTH_BACKEND_UNIT:-}"
STATE_DIR="${STELLA_HEALTH_STATE_DIR:-/var/lib/stella-health}"
NS="${STELLA_HEALTH_NAMESPACE:-ai-agents}"
SETTLE="${STELLA_HEALTH_SETTLE_SECONDS:-10}"
SYSTEMCTL="${STELLA_HEALTH_SYSTEMCTL:-systemctl}"
ALERT_AFTER=2

mkdir -p "$STATE_DIR"

# A deploy is running (start-k8s.sh touched the marker): the pods are meant to
# be down. An hour-old marker is a deploy that died, so it no longer counts.
MARKER="${STELLA_HEALTH_DEPLOY_MARKER:-}"
if [[ -n "$MARKER" && -f "$MARKER" ]] && [[ -n "$(find "$MARKER" -mmin -60 2>/dev/null)" ]]; then
    exit 0
fi
COUNT_FILE="$STATE_DIR/failures"
ALERTED_FILE="$STATE_DIR/alerted"

answers() { curl -fsS -o /dev/null --max-time 5 "$1" 2>/dev/null; }

log() { echo "$1"; command -v logger >/dev/null 2>&1 && logger -t "stella-health" -p "user.$2" -- "$1"; }

notify() {
    local text="$1"
    [[ -n "${STELLA_ALERT_WEBHOOK_URL:-}" ]] || return 0
    local body
    body=$(printf '%s' "$text" | sed 's/\\/\\\\/g; s/"/\\"/g')
    curl -fsS -o /dev/null --max-time 10 -X POST -H 'Content-Type: application/json' \
        -d "{\"text\":\"${body}\"}" "$STELLA_ALERT_WEBHOOK_URL" 2>/dev/null \
        || log "stella-health: could not reach the alert webhook" warning
}

down() {
    local d=()
    answers "$FRONTEND_URL" || d+=("frontend ($FRONTEND_URL)")
    answers "$BACKEND_URL" || d+=("backend ($BACKEND_URL)")
    (( ${#d[@]} )) && printf '%s\n' "${d[@]}"
}

host="$(hostname 2>/dev/null || echo server)"
failing="$(down)"

if [[ -n "$failing" ]]; then
    # Restart the forwards that are quiet, then look again.
    [[ "$failing" == *frontend* && -n "$FRONTEND_UNIT" ]] && "$SYSTEMCTL" restart "$FRONTEND_UNIT" 2>/dev/null
    [[ "$failing" == *backend* && -n "$BACKEND_UNIT" ]] && "$SYSTEMCTL" restart "$BACKEND_UNIT" 2>/dev/null
    sleep "$SETTLE"
    failing="$(down)"
fi

if [[ -z "$failing" ]]; then
    if [[ -f "$ALERTED_FILE" ]]; then
        log "STELLA ($NS on $host) answers again." notice
        notify "STELLA ($NS on $host) answers again."
    fi
    rm -f "$COUNT_FILE" "$ALERTED_FILE"
    exit 0
fi

count=$(( $(cat "$COUNT_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$COUNT_FILE"
what="$(echo "$failing" | paste -sd ',' - | sed 's/,/, /g')"

if (( count >= ALERT_AFTER )) && [[ ! -f "$ALERTED_FILE" ]]; then
    msg="STELLA ($NS on $host) is not answering: $what. A forward restart didn't help. Check: systemctl status 'stella-$NS-*'; kubectl -n $NS get pods."
    log "$msg" err
    notify "$msg"
    date -u +%FT%TZ > "$ALERTED_FILE"
else
    log "STELLA ($NS on $host) not answering (run $count): $what" warning
fi
exit 1
