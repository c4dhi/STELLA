#!/usr/bin/env bash
#
# A server's port-forwards are systemd units that survive a closed shell and a
# reboot, and a timer alerts when the site stops answering (#270).
#
# Runs the real scripts/lib/port-forward-service.sh and scripts/health-check.sh
# with systemctl, kubectl, curl and ss replaced by stubs, writing units into a
# temp dir. Touches no systemd, no cluster and no network.
#
#   ./scripts/port-forward-service-test.sh
#
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
# Never ai-agents: that is Felix's namespace, and his forwards must not be touched.
NS="pf-svc-test-$$"
LEGACY_PIDS=()
cleanup() {
    for pid in "${LEGACY_PIDS[@]:-}"; do [[ -n "$pid" ]] && kill "$pid" 2>/dev/null; done
    rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/bin" "$WORK/scripts" "$WORK/units" "$WORK/lib" "$WORK/conf" "$WORK/state"
# systemctl: record every call.
printf '#!/usr/bin/env bash\necho "$*" >> "%s/systemctl.log"\n' "$WORK" > "$WORK/bin/systemctl"
# kubectl: only its path matters here.
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/kubectl"
# curl: a URL answers unless its port is listed in $WORK/down; a POST (the
# alert webhook) is recorded.
cat > "$WORK/bin/curl" <<EOF
#!/usr/bin/env bash
args="\$*"
if [[ "\$args" == *"-X POST"* ]]; then
    for a in "\$@"; do prev_d=\$d; d=\$a; [[ "\$prev_d" == "-d" ]] && echo "\$a" >> "$WORK/webhook.log"; done
    exit 0
fi
url="\${@: -1}"
for port in \$(cat "$WORK/down" 2>/dev/null); do [[ "\$url" == *":\$port/"* ]] && exit 7; done
exit 0
EOF
# ss: report whatever $WORK/ss.out holds.
printf '#!/usr/bin/env bash\ncat "%s/ss.out" 2>/dev/null\n' "$WORK" > "$WORK/bin/ss"
# SCRIPT_DIR for the library: the real health check, and a daemon stub that
# only records it was asked to stop (the real one would pkill real forwards).
cp "$REPO/scripts/health-check.sh" "$WORK/scripts/health-check.sh"
printf '#!/usr/bin/env bash\necho "$KUBERNETES_NAMESPACE $*" >> "%s/daemon.log"\n' "$WORK" > "$WORK/scripts/port-forward-daemon.sh"
chmod +x "$WORK/bin/"* "$WORK/scripts/"*

FAILED=0
check() {
    if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; FAILED=1; fi
}

# Source the deploy library the way start-k8s.sh does, with test paths.
lib() {
    env -i HOME="$HOME" PATH="$WORK/bin:$PATH" \
        PF_UNIT_DIR="$WORK/units" PF_LIB_DIR="$WORK/lib" PF_CONF_DIR="$WORK/conf" \
        PF_STATE_DIR="$WORK/state" PF_SUDO="" PF_WAIT_SECONDS=3 \
        KUBERNETES_NAMESPACE="$NS" FRONTEND_PORT=8080 BACKEND_PORT=3000 POSTGRES_PORT=5432 \
        STELLA_ALERT_WEBHOOK_URL="${HOOK:-}" \
        bash -c '
            source "$1/scripts/lib/colors.sh"; source "$1/scripts/lib/utils.sh"
            source "$1/scripts/lib/port-forward-service.sh"
            trap - EXIT ERR
            SCRIPT_DIR="$3/scripts"
            eval "$2"
        ' _ "$REPO" "$1" "$WORK"
}

# --- which deploys get units -------------------------------------------------
check "a local deploy keeps the daemon" \
    '! NODE_ENV=local PF_ASSUME_SYSTEMD=1 lib "pf_service_wanted" 2>/dev/null'
if [[ "$(uname -s)" == "Linux" ]]; then
    check "a server deploy gets units" 'NODE_ENV=production PF_ASSUME_SYSTEMD=1 lib "export NODE_ENV=production PF_ASSUME_SYSTEMD=1; pf_service_wanted"'
fi

# --- the unit text -----------------------------------------------------------
unit="$(lib 'render_forward_unit frontend frontend-ui 8080 8080 /usr/local/bin/kubectl')"
check "the forward restarts whenever kubectl exits"   'grep -qx "Restart=always" <<< "$unit"'
check "it never stops retrying after a reboot"        'grep -qx "StartLimitIntervalSec=0" <<< "$unit"'
check "it starts on boot"                             'grep -qx "WantedBy=multi-user.target" <<< "$unit"'
check "it runs kubectl itself, on loopback only" \
    'grep -qx "ExecStart=/usr/local/bin/kubectl -n $NS port-forward --address 127.0.0.1 svc/frontend-ui 8080:8080" <<< "$unit"'

# --- install -----------------------------------------------------------------
: > "$WORK/systemctl.log"
HOOK="https://hooks.example.test/T0/abc" lib 'install_port_forward_service' >/dev/null 2>&1
log="$(cat "$WORK/systemctl.log")"
check "three forward units and the timer are written" \
    '[[ -f $WORK/units/stella-$NS-port-forward-frontend.service && -f $WORK/units/stella-$NS-port-forward-backend.service && -f $WORK/units/stella-$NS-port-forward-postgres.service && -f $WORK/units/stella-$NS-health.timer && -f $WORK/units/stella-$NS-health.service ]]'
check "no unit runs anything out of the checkout" '! grep -rq "$REPO" "$WORK/units"'
check "the health check is copied out of the checkout" 'cmp -s "$REPO/scripts/health-check.sh" "$WORK/lib/health-check.sh" && [[ -x "$WORK/lib/health-check.sh" ]]'
check "systemd is reloaded"                       'grep -qx "daemon-reload" <<< "$log"'
check "forwards and timer are enabled on boot" \
    'grep -q "^enable .*port-forward-frontend.service .*port-forward-backend.service .*port-forward-postgres.service stella-$NS-health.timer" <<< "$log"'
check "forwards are restarted, for the new pods"  'grep -q "^restart .*port-forward-frontend.service" <<< "$log"'
check "the health check knows the deploy marker" 'grep -qx "Environment=STELLA_HEALTH_DEPLOY_MARKER=$WORK/state/$NS/deploying" "$WORK/units/stella-$NS-health.service"'
check "and the finished deploy removes it" '[[ ! -e "$WORK/state/$NS/deploying" ]]'
check "the timer is started"                      'grep -qx "start stella-$NS-health.timer" <<< "$log"'
check "the webhook is in a root-only env file" \
    '[[ "$(stat -f %Lp "$WORK/conf/$NS-health.env" 2>/dev/null || stat -c %a "$WORK/conf/$NS-health.env")" == 600 ]] && grep -qx "STELLA_ALERT_WEBHOOK_URL=https://hooks.example.test/T0/abc" "$WORK/conf/$NS-health.env"'

: > "$WORK/systemctl.log"
HOOK="https://hooks.example.test/T0/abc" lib 'install_port_forward_service' >/dev/null 2>&1
check "an unchanged redeploy doesn't reload systemd" '! grep -qx "daemon-reload" "$WORK/systemctl.log"'
check "but still restarts the forwards"              'grep -q "^restart " "$WORK/systemctl.log"'

# --- an old daemon loop on the port is ended first ----------------------------
# A stand-in for a hand-started port-forward-daemon.sh with its kubectl child.
cat > "$WORK/port-forward-daemon.sh" <<EOF
#!/usr/bin/env bash
bash -c 'exec -a "kubectl port-forward -n pf-test svc/frontend-ui 8080:8080" sleep 300' &
echo \$! > "$WORK/legacy-kubectl.pid"
wait
EOF
chmod +x "$WORK/port-forward-daemon.sh"
"$WORK/port-forward-daemon.sh" & LEGACY_PIDS+=($!)
for _ in $(seq 1 20); do [[ -s "$WORK/legacy-kubectl.pid" ]] && break; sleep 0.1; done
kpid="$(cat "$WORK/legacy-kubectl.pid")"; LEGACY_PIDS+=("$kpid")
echo "LISTEN 0 4096 127.0.0.1:8080 0.0.0.0:* users:((\"kubectl\",pid=$kpid,fd=8))" > "$WORK/ss.out"
holders="$(lib 'pf_legacy_holders 8080')"
check "an old loop and its kubectl on :8080 are found" \
    'grep -qx "${LEGACY_PIDS[0]}" <<< "$holders" && grep -qx "$kpid" <<< "$holders"'
lib 'pf_end_legacy_forwards' >/dev/null 2>&1
sleep 0.5
check "the checkout's own daemon is told to stop, for this namespace only" 'grep -qx "$NS stop" "$WORK/daemon.log"'
check "and ended before the unit takes the port" '! kill -0 "${LEGACY_PIDS[0]}" 2>/dev/null && ! kill -0 "$kpid" 2>/dev/null'
rm -f "$WORK/ss.out"

# A kubectl orphaned to PID 1 by a dead loop still holds the port: it is ended
# too. A kubectl in one of our units (also under PID 1) is left to systemd.
( bash -c 'exec -a "kubectl port-forward -n pf-test svc/frontend-ui 8080:8080" sleep 300' & echo $! > "$WORK/orphan.pid" )
for _ in $(seq 1 20); do [[ -s "$WORK/orphan.pid" ]] && break; sleep 0.1; done
opid="$(cat "$WORK/orphan.pid")"; LEGACY_PIDS+=("$opid")
echo "LISTEN 0 4096 127.0.0.1:8080 0.0.0.0:* users:((\"kubectl\",pid=$opid,fd=8))" > "$WORK/ss.out"
check "the orphan's parent is PID 1" '[[ "$(ps -o ppid= -p "$opid" | tr -d " ")" == 1 ]]'
holders="$(lib 'pf_proc_cgroup() { echo "0::/user.slice/session-3.scope"; }; pf_legacy_holders 8080')"
check "an orphaned kubectl on :8080 is found" 'grep -qx "$opid" <<< "$holders"'
holders="$(lib 'pf_proc_cgroup() { echo "0::/system.slice/stella-$KUBERNETES_NAMESPACE-port-forward-frontend.service"; }; pf_legacy_holders 8080')"
check "a kubectl in our own unit is left alone" '[[ -z "$holders" ]]'
kill "$opid" 2>/dev/null
rm -f "$WORK/ss.out"

lib 'pf_mark_deploying' >/dev/null 2>&1
check "a server deploy marks itself as deploying" '[[ -f "$WORK/state/$NS/deploying" ]]'

# Every daemon loop of this namespace is ended, holding a port or not, in both
# forms: the current _forward-loop and the old `start` subshells (production's
# stopgap runs a daemon from August). Another namespace's loops are left.
spawn() { bash -c "exec -a \"$1\" sleep 300" >/dev/null 2>&1 & LEGACY_PIDS+=($!); SPAWNED=$!; }
spawn "/x/scripts/port-forward-daemon.sh _forward-loop frontend-ui 18080 8080"; mine1=$SPAWNED
spawn "/bin/bash /x/scripts/port-forward-daemon.sh start -d"; mine2=$SPAWNED
spawn "/y/scripts/port-forward-daemon.sh _forward-loop frontend-ui 18180 8080"; other=$SPAWNED
echo "$mine1 $mine2" > "$WORK/mine.pids"
sleep 0.3
# Only this test's own two loops report the test namespace. Every other
# process, including any real daemon loop on this machine, reports another
# namespace, so the code under test must leave it alone.
envfn='pf_proc_environ() { if grep -qw -- "$1" '"$WORK"'/mine.pids; then echo KUBERNETES_NAMESPACE=$KUBERNETES_NAMESPACE; else echo KUBERNETES_NAMESPACE=not-this-test; fi; }'
loops="$(lib "$envfn; pf_legacy_loops")"
check "a loop of this namespace is found, holding a port or not" 'grep -qx "$mine1" <<< "$loops"'
check "and an old-style start loop"                               'grep -qx "$mine2" <<< "$loops"'
check "nothing else is"                                           '[[ $(wc -l <<< "$loops") -eq 2 ]]'
lib "$envfn; pf_end_legacy_forwards" >/dev/null 2>&1
sleep 0.5
check "ending old forwards ends this namespace's loops" '! kill -0 "$mine1" 2>/dev/null && ! kill -0 "$mine2" 2>/dev/null'
check "and leaves the other namespace's running"        'kill -0 "$other" 2>/dev/null'
kill "$other" 2>/dev/null

# --- stop --------------------------------------------------------------------
: > "$WORK/systemctl.log"
lib 'stop_port_forward_service' >/dev/null 2>&1
check "--stop disables the timer and forwards, now and on boot" \
    'grep -q "^disable --now --quiet stella-$NS-health.timer .*port-forward-frontend.service" "$WORK/systemctl.log"'

# --- the health check --------------------------------------------------------
hc() {
    env -i PATH="$WORK/bin:$PATH" STELLA_HEALTH_STATE_DIR="$WORK/state" STELLA_HEALTH_SETTLE_SECONDS=0 \
        STELLA_HEALTH_FRONTEND_UNIT=fe.service STELLA_HEALTH_BACKEND_UNIT=be.service \
        STELLA_HEALTH_SYSTEMCTL="$WORK/bin/systemctl" STELLA_ALERT_WEBHOOK_URL=https://hooks.example.test/x \
        STELLA_HEALTH_DEPLOY_MARKER="${STELLA_HEALTH_DEPLOY_MARKER:-$WORK/no-deploy}" \
        "$REPO/scripts/health-check.sh" >/dev/null 2>&1
}
: > "$WORK/systemctl.log"; rm -f "$WORK/webhook.log" "$WORK/down"
hc; rc=$?
check "all answering: passes, restarts nothing, says nothing" \
    '[[ $rc == 0 && ! -s "$WORK/systemctl.log" && ! -f "$WORK/webhook.log" ]]'

echo 8080 > "$WORK/down"
hc; rc=$?
check "8080 down: the frontend forward is restarted" 'grep -qx "restart fe.service" "$WORK/systemctl.log" && ! grep -q "be.service" "$WORK/systemctl.log"'
check "first failed run fails the unit but doesn't alert yet" '[[ $rc == 1 && ! -f "$WORK/webhook.log" ]]'
hc; rc=$?
check "still down on the next run: the alert fires" \
    '[[ $rc == 1 ]] && grep -q "not answering: frontend (http://127.0.0.1:8080/)" "$WORK/webhook.log"'
hc
check "and fires once per outage" '[[ $(wc -l < "$WORK/webhook.log") -eq 1 ]]'
rm -f "$WORK/down"
hc; rc=$?
check "back up: says so once, and passes" '[[ $rc == 0 && $(wc -l < "$WORK/webhook.log") -eq 2 ]] && grep -q "answers again" "$WORK/webhook.log"'
hc
check "and stays quiet afterwards" '[[ $(wc -l < "$WORK/webhook.log") -eq 2 ]]'

# While a deploy runs (its marker is fresh) the pods are meant to be down: the
# check neither restarts nor counts nor alerts.
rm -rf "$WORK/state"; : > "$WORK/systemctl.log"; rm -f "$WORK/webhook.log"; echo 8080 > "$WORK/down"
touch "$WORK/deploying"
for _ in 1 2 3; do STELLA_HEALTH_DEPLOY_MARKER="$WORK/deploying" hc; rc=$?; done
check "during a deploy: passes, restarts nothing, never alerts" \
    '[[ $rc == 0 && ! -s "$WORK/systemctl.log" && ! -f "$WORK/webhook.log" ]]'
touch -t 202001010000 "$WORK/deploying"
STELLA_HEALTH_DEPLOY_MARKER="$WORK/deploying" hc; rc=$?
check "a marker left by a failed deploy is ignored after an hour" '[[ $rc == 1 ]] && grep -qx "restart fe.service" "$WORK/systemctl.log"'
rm -f "$WORK/deploying"

echo 8080 > "$WORK/down"; rm -f "$WORK/webhook.log"
env -i PATH="$WORK/bin:$PATH" STELLA_HEALTH_STATE_DIR="$WORK/state2" STELLA_HEALTH_SETTLE_SECONDS=0 \
    STELLA_HEALTH_SYSTEMCTL="$WORK/bin/systemctl" "$REPO/scripts/health-check.sh" >/dev/null 2>&1
env -i PATH="$WORK/bin:$PATH" STELLA_HEALTH_STATE_DIR="$WORK/state2" STELLA_HEALTH_SETTLE_SECONDS=0 \
    STELLA_HEALTH_SYSTEMCTL="$WORK/bin/systemctl" "$REPO/scripts/health-check.sh" >/dev/null 2>&1; rc=$?
check "without a webhook it still fails the unit, and posts nothing" '[[ $rc == 1 && ! -f "$WORK/webhook.log" ]]'

echo
if [[ $FAILED == 0 ]]; then echo "All checks passed."; else echo "Some checks FAILED."; fi
exit $FAILED
