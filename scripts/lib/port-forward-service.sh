#!/bin/bash
# =============================================================================
# port-forward-service.sh - a server's port-forwards as systemd units (#270)
# =============================================================================
# Caddy reaches STELLA through `kubectl port-forward` on 127.0.0.1:8080 and
# :3000. Until #270 those forwards were loops started from the deploy's own
# shell (port-forward-daemon.sh), so a reboot left the site down until somebody
# redeployed or restarted them by hand: production was unreachable from
# 3 to 5 Dec 2026.
#
# On a server deploy (--production on Linux with systemd) the forwards are now
# one systemd unit each, enabled on boot and restarted whenever kubectl exits.
# A timer checks every minute that the frontend and backend answer, restarts a
# forward that has gone quiet, and raises an alert when one stays down.
#
# Everything a unit runs is written by the deploy: kubectl itself, and a health
# check copied out of this checkout into /usr/local/lib/stella. No unit points
# into a git checkout, so a stale or deleted checkout can't break them.
#
# Local runs (Mac, or Linux without --production) keep port-forward-daemon.sh.
#
# Paths and commands can be overridden for scripts/port-forward-service-test.sh.

PF_UNIT_DIR="${PF_UNIT_DIR:-/etc/systemd/system}"
PF_LIB_DIR="${PF_LIB_DIR:-/usr/local/lib/stella}"
PF_CONF_DIR="${PF_CONF_DIR:-/etc/stella}"
PF_STATE_DIR="${PF_STATE_DIR:-/var/lib/stella-health}"
PF_KUBECONFIG="${PF_KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
PF_SUDO="${PF_SUDO-sudo}"
PF_SYSTEMCTL="${PF_SYSTEMCTL:-systemctl}"
PF_WAIT_SECONDS="${PF_WAIT_SECONDS:-90}"

# The forwards a server needs: "<name>:<service>:<local port>:<remote port>".
# postgres stays because the old daemon forwarded it too (loopback only, as
# before); the health check watches only frontend and backend.
pf_forwards() {
    echo "frontend:frontend-ui:${FRONTEND_PORT:-8080}:8080"
    echo "backend:session-management-server:${BACKEND_PORT:-3000}:3000"
    echo "postgres:postgres:${POSTGRES_PORT:-5432}:5432"
}

pf_unit_prefix() { echo "stella-${KUBERNETES_NAMESPACE:-ai-agents}"; }
pf_forward_unit() { echo "$(pf_unit_prefix)-port-forward-$1.service"; }
pf_health_unit() { echo "$(pf_unit_prefix)-health"; }

# Is this deploy one whose forwards belong to systemd?
pf_service_wanted() {
    [[ "${NODE_ENV:-}" == "production" ]] || return 1
    [[ "$(uname -s)" == "Linux" ]] || return 1
    command -v "$PF_SYSTEMCTL" >/dev/null 2>&1 || return 1
    [[ -d /run/systemd/system || -n "${PF_ASSUME_SYSTEMD:-}" ]]
}

# --- unit text (pure: prints, touches nothing) -------------------------------

render_forward_unit() {
    local name="$1" service="$2" local_port="$3" remote_port="$4" kubectl="$5"
    local ns="${KUBERNETES_NAMESPACE:-ai-agents}"
    cat <<EOF
# Written by scripts/start-k8s.sh (scripts/lib/port-forward-service.sh, #270).
# A redeploy rewrites it; edit the script, not this file.
[Unit]
Description=STELLA ${ns}: svc/${service} on 127.0.0.1:${local_port}
After=network-online.target k3s.service
Wants=network-online.target
# Never give up: after a reboot the pods take minutes to come back.
StartLimitIntervalSec=0

[Service]
Type=simple
Environment=KUBECONFIG=${PF_KUBECONFIG}
ExecStart=${kubectl} -n ${ns} port-forward --address 127.0.0.1 svc/${service} ${local_port}:${remote_port}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
}

render_health_service() {
    local ns="${KUBERNETES_NAMESPACE:-ai-agents}" prefix
    prefix="$(pf_unit_prefix)"
    cat <<EOF
# Written by scripts/start-k8s.sh (scripts/lib/port-forward-service.sh, #270).
[Unit]
Description=STELLA ${ns}: check that the frontend and backend answer

[Service]
Type=oneshot
EnvironmentFile=-${PF_CONF_DIR}/${ns}-health.env
Environment=STELLA_HEALTH_STATE_DIR=${PF_STATE_DIR}/${ns}
Environment=STELLA_HEALTH_NAMESPACE=${ns}
Environment=STELLA_HEALTH_DEPLOY_MARKER=${PF_STATE_DIR}/${ns}/deploying
Environment=STELLA_HEALTH_FRONTEND_URL=http://127.0.0.1:${FRONTEND_PORT:-8080}/
Environment=STELLA_HEALTH_BACKEND_URL=http://127.0.0.1:${BACKEND_PORT:-3000}/health
Environment=STELLA_HEALTH_FRONTEND_UNIT=${prefix}-port-forward-frontend.service
Environment=STELLA_HEALTH_BACKEND_UNIT=${prefix}-port-forward-backend.service
ExecStart=${PF_LIB_DIR}/health-check.sh
EOF
}

render_health_timer() {
    local ns="${KUBERNETES_NAMESPACE:-ai-agents}"
    cat <<EOF
# Written by scripts/start-k8s.sh (scripts/lib/port-forward-service.sh, #270).
[Unit]
Description=STELLA ${ns}: check every minute that the site answers

[Timer]
OnBootSec=15min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
}

# --- a deploy in progress ----------------------------------------------------
# During a deploy the pods are meant to be down. The health check skips its
# runs while this marker is under an hour old, so a deploy doesn't raise an
# alert, and a deploy that died half-way doesn't silence it for good.
pf_deploy_marker() { echo "$PF_STATE_DIR/${KUBERNETES_NAMESPACE:-ai-agents}/deploying"; }

pf_mark_deploying() {
    [[ -n "$PF_SUDO" ]] && ! $PF_SUDO -n true 2>/dev/null && return 0
    $PF_SUDO mkdir -p "$(dirname "$(pf_deploy_marker)")" 2>/dev/null \
        && $PF_SUDO touch "$(pf_deploy_marker)" 2>/dev/null
    return 0
}

pf_clear_deploying() { $PF_SUDO rm -f "$(pf_deploy_marker)" 2>/dev/null; return 0; }

# --- installing --------------------------------------------------------------

# Write $2 to $1 as root, mode $3, only if it changed. Returns 0 if written.
pf_put_file() {
    local dest="$1" content="$2" mode="$3" tmp
    # sudo cat: the alert env file is root-only.
    if [[ -f "$dest" ]] && [[ "$($PF_SUDO cat "$dest" 2>/dev/null)" == "$content" ]]; then
        return 1
    fi
    tmp="$(mktemp)"
    printf '%s\n' "$content" > "$tmp"
    $PF_SUDO mkdir -p "$(dirname "$dest")"
    $PF_SUDO install -m "$mode" "$tmp" "$dest"
    rm -f "$tmp"
    return 0
}

# Pids of a port-forward-daemon.sh loop (and its kubectl) holding a port, so a
# leftover from before #270 (or a hand-started stopgap) can be ended before the
# unit takes the port. Anything else on the port is left alone.
pf_legacy_holders() {
    local port="$1" pid ppid cmd
    for pid in $($PF_SUDO ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
        cmd="$(ps -o args= -p "$pid" 2>/dev/null)"
        [[ "$cmd" == *"kubectl"*"port-forward"* ]] || continue
        ppid="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')"
        if [[ -n "$ppid" ]] && ps -o args= -p "$ppid" 2>/dev/null | grep -q 'port-forward-daemon.sh'; then
            echo "$ppid"
        fi
        # A kubectl in one of our units is systemd's to restart. Its parent is
        # PID 1, but so is a kubectl orphaned by a dead loop, which must go:
        # only the cgroup tells them apart.
        pf_proc_cgroup "$pid" | grep -q "/$(pf_unit_prefix)-port-forward-" && continue
        echo "$pid"
    done
}

pf_proc_cgroup() { $PF_SUDO cat "/proc/$1/cgroup" 2>/dev/null; }
pf_proc_environ() { $PF_SUDO cat "/proc/$1/environ" 2>/dev/null | tr '\0' '\n'; }

# Every port-forward-daemon.sh loop of this namespace, holding a port or not.
# Each deploy before #270 left its loops behind, and the ones not holding a
# port keep retrying, ready to take it the moment a unit restarts: the dev
# server had twelve. Both forms: `_forward-loop` (since September) and the
# `start` subshells of the older daemon production's stopgap runs. The
# namespace comes from the loop's environment, ai-agents when unset (the
# daemon's own default); a loop whose environment can't be read is left.
pf_legacy_loops() {
    local ns="${KUBERNETES_NAMESPACE:-ai-agents}" pid env loop_ns
    for pid in $(pgrep -f 'port-forward-daemon\.sh (_forward-loop|start|restart)' 2>/dev/null); do
        [[ "$pid" == "$$" ]] && continue
        env="$(pf_proc_environ "$pid")"
        [[ -n "$env" ]] || continue
        loop_ns="$(sed -n 's/^KUBERNETES_NAMESPACE=//p' <<< "$env" | head -1)"
        [[ "${loop_ns:-ai-agents}" == "$ns" ]] && echo "$pid"
    done
}

pf_end_legacy_forwards() {
    # This checkout's own daemon first: it knows its pid files.
    if [[ -x "${SCRIPT_DIR:-}/port-forward-daemon.sh" ]]; then
        KUBERNETES_NAMESPACE="${KUBERNETES_NAMESPACE:-ai-agents}" PID_DIR="${PID_DIR:-}" \
            "${SCRIPT_DIR}/port-forward-daemon.sh" stop >/dev/null 2>&1 || true
    fi
    # Then every loop started elsewhere (other runner checkouts, setsid nohup
    # by hand), and after them any kubectl still holding one of our ports.
    local loops line name service local_port remote_port pids
    loops="$(pf_legacy_loops)"
    if [[ -n "$loops" ]]; then
        verbose "Ending $(wc -l <<< "$loops" | tr -d ' ') old port-forward loop(s)"
        # shellcheck disable=SC2086
        $PF_SUDO kill $loops 2>/dev/null || true
        sleep 1
    fi
    while IFS= read -r line; do
        IFS=':' read -r name service local_port remote_port <<< "$line"
        pids="$(pf_legacy_holders "$local_port")"
        if [[ -n "$pids" ]]; then
            verbose "Ending old port-forward loop on :$local_port (pids $(echo $pids))"
            # shellcheck disable=SC2086
            $PF_SUDO kill $pids 2>/dev/null || true
        fi
    done < <(pf_forwards)
}

pf_wait_for_port() {
    local url="$1" waited=0
    while (( waited < PF_WAIT_SECONDS )); do
        curl -fsS -o /dev/null --max-time 5 "$url" 2>/dev/null && return 0
        sleep 3
        waited=$((waited + 3))
    done
    return 1
}

install_port_forward_service() {
    local kubectl
    kubectl="$(command -v kubectl 2>/dev/null)"
    if [[ -z "$kubectl" ]]; then
        warning "kubectl not found on PATH; can't install the port-forward units"
        return 1
    fi
    if [[ -n "$PF_SUDO" ]] && ! $PF_SUDO -n true 2>/dev/null; then
        warning "No passwordless sudo; can't install the port-forward units"
        return 1
    fi

    local ns="${KUBERNETES_NAMESPACE:-ai-agents}" units=() line name service local_port remote_port
    local changed=false

    while IFS= read -r line; do
        IFS=':' read -r name service local_port remote_port <<< "$line"
        pf_put_file "$PF_UNIT_DIR/$(pf_forward_unit "$name")" \
            "$(render_forward_unit "$name" "$service" "$local_port" "$remote_port" "$kubectl")" 644 \
            && changed=true
        units+=("$(pf_forward_unit "$name")")
    done < <(pf_forwards)

    pf_put_file "$PF_LIB_DIR/health-check.sh" "$(cat "$SCRIPT_DIR/health-check.sh")" 755 || true
    pf_put_file "$PF_UNIT_DIR/$(pf_health_unit).service" "$(render_health_service)" 644 && changed=true
    pf_put_file "$PF_UNIT_DIR/$(pf_health_unit).timer" "$(render_health_timer)" 644 && changed=true

    # Where the alert goes (#270): STELLA_ALERT_WEBHOOK_URL from the env file.
    # Root-only, because a webhook URL is a credential. Never echoed.
    pf_put_file "$PF_CONF_DIR/${ns}-health.env" \
        "STELLA_ALERT_WEBHOOK_URL=${STELLA_ALERT_WEBHOOK_URL:-}" 600 || true

    [[ "$changed" == "true" ]] && $PF_SUDO "$PF_SYSTEMCTL" daemon-reload

    pf_end_legacy_forwards

    # restart, not start: a redeploy replaced the pods, and a forward pinned to
    # the old pod would answer nothing until kubectl noticed.
    $PF_SUDO "$PF_SYSTEMCTL" enable --quiet "${units[@]}" "$(pf_health_unit).timer"
    $PF_SUDO "$PF_SYSTEMCTL" restart "${units[@]}"
    $PF_SUDO "$PF_SYSTEMCTL" start "$(pf_health_unit).timer"
    pf_clear_deploying

    if ! pf_wait_for_port "http://127.0.0.1:${FRONTEND_PORT:-8080}/" \
        || ! pf_wait_for_port "http://127.0.0.1:${BACKEND_PORT:-3000}/health"; then
        warning "Port-forward units are installed but :${FRONTEND_PORT:-8080}/:${BACKEND_PORT:-3000} don't answer yet"
        echo -e "   ${ARROW} sudo systemctl status '$(pf_unit_prefix)-port-forward-*'"
        return 0
    fi
    echo -e "   ${ARROW} systemd: ${units[*]} (start on boot, restart on exit)"
    echo -e "   ${ARROW} health check: $(pf_health_unit).timer, every minute"
    if [[ -z "${STELLA_ALERT_WEBHOOK_URL:-}" ]]; then
        echo -e "   ${ARROW} ${YELLOW}No STELLA_ALERT_WEBHOOK_URL: an outage is only logged (journalctl -u $(pf_health_unit))${NC}"
    fi
    return 0
}

# Is anything of ours installed for this namespace?
pf_service_installed() {
    [[ -f "$PF_UNIT_DIR/$(pf_forward_unit frontend)" ]]
}

# --stop: stop the forwards and the health check, and keep them off across a
# reboot until the next deploy enables them again.
stop_port_forward_service() {
    pf_service_installed || return 0
    local units=() line name
    while IFS= read -r line; do
        name="${line%%:*}"
        units+=("$(pf_forward_unit "$name")")
    done < <(pf_forwards)
    $PF_SUDO "$PF_SYSTEMCTL" disable --now --quiet "$(pf_health_unit).timer" "${units[@]}" 2>/dev/null || true
    verbose "Stopped and disabled ${units[*]} and $(pf_health_unit).timer"
}
