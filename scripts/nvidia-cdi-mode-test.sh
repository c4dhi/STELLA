#!/usr/bin/env bash
#
# GPU pods keep the GPU across a systemd daemon-reload (#261).
#
# In the toolkit's legacy mode under K3s with the systemd cgroup driver, any
# `systemctl daemon-reload` (unattended-upgrades runs one) takes the GPU
# devices away from running pods: `Failed to initialize NVML: Unknown Error`.
# With a static CDI spec and mode = "cdi" the devices are in the container's
# own spec and survive the reload (tested on the dev server, 3 Dec 2026).
#
# ensure_nvidia_container_toolkit now writes the spec and switches to CDI mode,
# and stays in legacy mode when the spec can't be written (driver 565's
# nvidia-ctk crashes in nvsandboxutils on production), rather than breaking the
# GPU. This runs the real function with sudo, nvidia-ctk and systemctl replaced
# by stubs and the config paths pointed at a temp dir. Touches no host.
#
#   ./scripts/nvidia-cdi-mode-test.sh
#
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
# sudo: run the command as is.
cat > "$WORK/bin/sudo" <<'EOF'
#!/usr/bin/env bash
exec "$@"
EOF
# nvidia-ctk cdi generate --output=FILE: writes a spec, or crashes like driver 565.
cat > "$WORK/bin/nvidia-ctk" <<'EOF'
#!/usr/bin/env bash
echo "nvidia-ctk $*" >> "$CALLS"
out=""
for arg in "$@"; do case "$arg" in --output=*) out="${arg#--output=}" ;; esac; done
# Like the real one: an output name without .yaml/.json gets .yaml appended.
[[ -n "$out" && "$out" != *.yaml && "$out" != *.json ]] && out="$out.yaml"
if [[ "$CTK_BEHAVIOUR" == crash ]]; then
    [[ -n "$out" ]] && echo "cdiVersion: 0.5.0" > "$out"
    echo "free(): invalid pointer" >&2
    exit 134
fi
[[ -n "$out" ]] && printf 'cdiVersion: 0.5.0\nkind: nvidia.com/gpu\ndevices:\n- name: all\n' > "$out"
exit 0
EOF
cat > "$WORK/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$CALLS"
case "$1" in
    is-active) exit 0 ;;
    list-unit-files) printf '%s enabled enabled\n' "${@:2}" ;;
esac
exit 0
EOF
cat > "$WORK/bin/nvidia-container-runtime" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$WORK/bin/"*

# A host as the dev server had it: legacy mode, a stale spec in /etc/cdi.
make_host() {
    local host="$WORK/$1"
    rm -rf "$host"
    mkdir -p "$host/etc-cdi" "$host/run-cdi"
    printf '[nvidia-container-runtime]\n%s\nlog-level = "info"\n' "$2" > "$host/config.toml"
    [[ "$3" == stale ]] && echo "stale: 580.95.05" > "$host/etc-cdi/nvidia.yaml"
    [[ "$3" == current ]] && printf 'cdiVersion: 0.5.0\nkind: nvidia.com/gpu\n' > "$host/run-cdi/nvidia.yaml"
    : > "$host/calls"
    echo "$host"
}

run_ensure() {
    local host="$1" behaviour="$2" dry="$3"
    env -i HOME="$HOME" PATH="$WORK/bin:$PATH" CALLS="$host/calls" CTK_BEHAVIOUR="$behaviour" bash -c '
        set -e
        cd /
        source "$1/scripts/lib/colors.sh"; source "$1/scripts/lib/utils.sh"; source "$1/scripts/lib/k3s.sh"
        trap - EXIT ERR
        OS_TYPE=linux VERBOSE_MODE=false DRY_RUN_MODE="$3"
        NVIDIA_RUNTIME_CONFIG="$2/config.toml" NVIDIA_CDI_ETC_DIR="$2/etc-cdi" NVIDIA_CDI_RUN_DIR="$2/run-cdi"
        ensure_nvidia_container_toolkit
        echo "MODE_CHANGED=${NVIDIA_RUNTIME_MODE_CHANGED:-false}"
    ' _ "$REPO" "$host" "$dry" 2>&1
}

FAILED=0
check() {
    if eval "$2"; then
        echo "  ok    $1"
    else
        echo "  FAIL  $1"
        FAILED=1
    fi
}

echo "spec written: switches to CDI mode"
H=$(make_host a 'mode = "legacy"' stale)
OUT=$(run_ensure "$H" ok false)
check "mode is cdi" 'grep -qx "mode = \"cdi\"" "$H/config.toml"'
check "the other settings are kept" 'grep -qx "log-level = \"info\"" "$H/config.toml"'
check "fresh spec in the run dir" 'grep -q "kind: nvidia.com/gpu" "$H/run-cdi/nvidia.yaml"'
check "stale /etc/cdi spec is out of the CDI dir" '[[ ! -e "$H/etc-cdi/nvidia.yaml" ]]'
check "stale spec kept aside, not deleted" 'ls "$H/etc-cdi" | grep -q "nvidia.yaml.replaced-"'
check "only one spec in the run dir" '[[ "$(ls -A "$H/run-cdi")" == "nvidia.yaml" ]]'
check "refresh on driver change is switched on" 'grep -q "systemctl enable --now nvidia-cdi-refresh.path" "$H/calls"'
check "spec is rewritten at boot (/var/run is tmpfs)" 'grep -qE "systemctl enable( --now)? nvidia-cdi-refresh.service" "$H/calls"'
check "K3s restarted once" '[[ $(grep -c "systemctl restart k3s" "$H/calls") -eq 1 ]]'
check "tells the deploy to recreate the GPU pods" 'grep -qx "MODE_CHANGED=true" <<<"$OUT"'

echo "spec generator crashes (driver 565): stays in legacy mode"
H=$(make_host b 'mode = "legacy"' none)
OUT=$(run_ensure "$H" crash false)
check "mode stays legacy" 'grep -qx "mode = \"legacy\"" "$H/config.toml"'
check "no half-written spec left in the run dir" '[[ -z "$(ls -A "$H/run-cdi")" ]]'
check "warns, pointing to the docs" 'grep -q "daemon-reload" <<<"$OUT" && grep -q "gpu" <<<"$OUT"'
check "no K3s restart" '! grep -q "restart k3s" "$H/calls"'
check "no pod recreation" 'grep -qx "MODE_CHANGED=false" <<<"$OUT"'

echo "jit-cdi default from a fresh toolkit install, spec written: CDI mode"
H=$(make_host c 'mode = "auto"' none)
OUT=$(run_ensure "$H" ok false)
check "mode is cdi" 'grep -qx "mode = \"cdi\"" "$H/config.toml"'

echo "jit-cdi default, spec generator crashes: legacy, as before #261"
H=$(make_host d 'mode = "auto"' none)
OUT=$(run_ensure "$H" crash false)
check "mode is legacy" 'grep -qx "mode = \"legacy\"" "$H/config.toml"'
check "K3s restarted for the mode change" '[[ $(grep -c "systemctl restart k3s" "$H/calls") -eq 1 ]]'

echo "already in CDI mode: refreshes the spec, changes nothing else"
H=$(make_host e 'mode = "cdi"' current)
OUT=$(run_ensure "$H" ok false)
check "mode stays cdi" 'grep -qx "mode = \"cdi\"" "$H/config.toml"'
check "spec refreshed" 'grep -q "devices:" "$H/run-cdi/nvidia.yaml"'
check "only one spec in the run dir" '[[ "$(ls -A "$H/run-cdi")" == "nvidia.yaml" ]]'
check "no warning" '! grep -q "could not" <<<"$OUT"'
check "no K3s restart" '! grep -q "restart k3s" "$H/calls"'
check "no pod recreation" 'grep -qx "MODE_CHANGED=false" <<<"$OUT"'

echo "already in CDI mode, generator crashes, spec still there: keeps CDI"
H=$(make_host g 'mode = "cdi"' current)
OUT=$(run_ensure "$H" crash false)
check "mode stays cdi" 'grep -qx "mode = \"cdi\"" "$H/config.toml"'
check "says it keeps the existing spec" 'grep -q "keeping the one" <<<"$OUT"'
check "no K3s restart" '! grep -q "restart k3s" "$H/calls"'

echo "already in CDI mode, generator crashes, no spec (e.g. after a reboot): back to legacy"
H=$(make_host h 'mode = "cdi"' none)
OUT=$(run_ensure "$H" crash false)
check "mode is legacy, so the GPU pods can still start" 'grep -qx "mode = \"legacy\"" "$H/config.toml"'
check "says there is no spec" 'grep -q "no CDI spec" <<<"$OUT"'
check "K3s restarted once" '[[ $(grep -c "systemctl restart k3s" "$H/calls") -eq 1 ]]'
check "tells the deploy to recreate the GPU pods" 'grep -qx "MODE_CHANGED=true" <<<"$OUT"'

echo "dry run: says what it would do, changes nothing"
H=$(make_host f 'mode = "legacy"' stale)
OUT=$(run_ensure "$H" ok true)
check "says it would switch to CDI mode" 'grep -q "Would .*cdi" <<<"$OUT"'
check "config untouched" 'grep -qx "mode = \"legacy\"" "$H/config.toml"'
check "stale spec untouched" '[[ -e "$H/etc-cdi/nvidia.yaml" ]]'
check "nothing run" '[[ ! -s "$H/calls" ]]'

echo "the deploy recreates every pod after a mode change"
check "restart_services restarts all deployments on NVIDIA_RUNTIME_MODE_CHANGED" \
    'grep -q "NVIDIA_RUNTIME_MODE_CHANGED" "$REPO/scripts/lib/deploy.sh"'
# Each branch logs its own reason: the ConfigMap message stays in the ConfigMap branch.
RESTART_BRANCHES=$(sed -n '/^restart_services()/,/^}/p' "$REPO/scripts/lib/deploy.sh")
check "the ConfigMap branch still says ConfigMap changed" \
    'awk "/CONFIGMAP_CHANGED/{b=1} /NVIDIA_RUNTIME_MODE_CHANGED/{b=0} b && /ConfigMap changed - restarting/{f=1} END{exit !f}" <<<"$RESTART_BRANCHES"'
check "the NVIDIA branch logs only its own reason" \
    '! awk "/NVIDIA_RUNTIME_MODE_CHANGED/{b=1} /REBUILT_SERVICES\[@\]/{b=0} b && /ConfigMap changed/{f=1} END{exit !f}" <<<"$RESTART_BRANCHES"'

exit $FAILED
