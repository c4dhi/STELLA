#!/usr/bin/env bash
#
# SHARED_HOST=true leaves other software on the machine alone (#1209), and
# SPEECH_GPU_UUID puts speech on one GPU (#1204).
#
# Runs the real functions with docker, sudo, systemctl and nvidia-smi replaced
# by stubs that log their calls. Touches no host.
#
#   ./scripts/shared-host-test.sh
#
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"

for tool in docker sudo systemctl nvidia-ctk nvidia-container-runtime; do
    cat > "$WORK/bin/$tool" <<'EOS'
#!/usr/bin/env bash
echo "$(basename "$0") $*" >> "$CALLS"
case "$*" in
    "system df"*) echo "Build 90GB" ;;
    "info -f"*) echo /var/lib/docker ;;
esac
exit 0
EOS
done
cat > "$WORK/bin/nvidia-smi" <<'EOS'
#!/usr/bin/env bash
case "$*" in
    *query-gpu=uuid*) printf 'GPU-aaa\nGPU-bbb\n' ;;
    *query-gpu=name*) [[ "$*" == *"-i GPU-bbb"* ]] && echo "Second GPU" || echo "First GPU" ;;
    -L) echo "GPU 0: First GPU (UUID: GPU-aaa)"; echo "GPU 1: Second GPU (UUID: GPU-bbb)" ;;
    *) echo 1 ;;
esac
EOS
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/kubectl"
chmod +x "$WORK/bin/"*

# run SHARED_HOST SPEECH_GPU_UUID COMMAND: output on stdout, stub calls in $WORK/calls
run() {
    : > "$WORK/calls"
    env -i HOME="$HOME" PATH="$WORK/bin:$PATH" CALLS="$WORK/calls" SHARED_HOST="$1" SPEECH_GPU_UUID="$2" bash -c '
        cd "$1"
        for lib in colors utils k3s build deploy; do source "scripts/lib/$lib.sh"; done
        trap - EXIT ERR; set +eu
        OS_TYPE=linux DRY_RUN_MODE=false VERBOSE_MODE=false ENABLE_GPU=true
        KUBERNETES_NAMESPACE=ai-agents IMAGE_TAG=test TEMP_DIR="$2"
        NVIDIA_RUNTIME_CONFIG="$2/config.toml" NVIDIA_CDI_ETC_DIR="$2/etc" NVIDIA_CDI_RUN_DIR="$2/run"
        eval "$3"
    ' _ "$REPO" "$WORK" "$3" 2>&1
}

FAILED=0
check() {
    if eval "$2"; then echo "  ok    $1"; else echo "  FAIL  $1"; FAILED=1; fi
}
calls() { grep -qE -- "$1" "$WORK/calls"; }

echo "cleaning up images and the build cache"
run false "" prune_dangling_images >/dev/null
check "default: every untagged image, as before" 'calls "^docker image prune -f$"'
run true "" prune_dangling_images >/dev/null
check "shared: only images with STELLA's label" 'calls "^docker image prune -f --filter label=ai.stella.image=true$"'
check "shared: builds put that label on" '[[ "$(run true "" stella_image_label)" == "--label ai.stella.image=true" ]]'
check "default: builds add no label" '[[ -z "$(run false "" stella_image_label)" ]]'
run false "" trim_build_cache >/dev/null
check "default: the build cache is trimmed" 'calls "^docker buildx prune"'
run true "" trim_build_cache >/dev/null
check "shared: the build cache is left alone" '! calls "prune"'

echo "Docker's and NVIDIA's settings"
OUT=$(run true "" "STELLA_DATA_ROOT=$WORK/data; ensure_docker_data_root")
check "shared: Docker is not moved or restarted" '! calls "^sudo" && grep -q "Docker stays at" <<<"$OUT"'
run false "" "STELLA_DATA_ROOT=$WORK/data; ensure_docker_data_root" >/dev/null
check "default: Docker is moved, as before" 'calls "^sudo systemctl restart docker"'
printf 'mode = "auto"\n' > "$WORK/config.toml"
OUT=$(run true "" ensure_nvidia_container_toolkit)
check "shared: the NVIDIA runtime is left alone" '[[ ! -s "$WORK/calls" && -z "$OUT" ]]'
printf 'mode = "legacy"\n' > "$WORK/config.toml"
OUT=$(run true "" ensure_nvidia_container_toolkit)
check "shared, legacy mode: warns and changes nothing" '[[ ! -s "$WORK/calls" ]] && grep -q "daemon-reload" <<<"$OUT"'

echo "speech on one GPU"
gpu_of() { grep -A1 '^        - name: NVIDIA_VISIBLE_DEVICES$' "$WORK/$1" | tail -1 | sed 's/^          value: //'; }
cp "$REPO/k8s/06-session-management-server.yaml" "$WORK/06-session-management-server-updated.yaml"
# generate_gpu_manifests picks sed's in-place flag by system.
HOST_OS=linux; [[ "$(uname)" == Darwin ]] && HOST_OS=macos
run false GPU-bbb "OS_TYPE=$HOST_OS; generate_gpu_manifests" >/dev/null
check "speech recognition gets the chosen GPU" '[[ "$(gpu_of 08-stt-service.yaml)" == "\"GPU-bbb\"" ]]'
check "the voice gets the chosen GPU" '[[ "$(gpu_of 09-tts-service.yaml)" == "\"GPU-bbb\"" ]]'
check "monitoring still sees all" '[[ "$(gpu_of 06-session-management-server-updated.yaml)" == "\"all\"" ]]'
cp "$REPO/k8s/06-session-management-server.yaml" "$WORK/06-session-management-server-updated.yaml"
run false "" "OS_TYPE=$HOST_OS; generate_gpu_manifests" >/dev/null
check "both run with the NVIDIA runtime" '[[ $(grep -h "^      runtimeClassName: nvidia" "$WORK/08-stt-service.yaml" "$WORK/09-tts-service.yaml" | wc -l) -eq 2 ]]'
check "nothing chosen: all GPUs, as before" '[[ "$(gpu_of 08-stt-service.yaml)$(gpu_of 09-tts-service.yaml)" == "\"all\"\"all\"" ]]'
check "nothing left to substitute" '! grep -q "# GPU: \(- name\|  value\)" "$WORK/08-stt-service.yaml" "$WORK/09-tts-service.yaml"'
OUT=$(run true GPU-bbb "setup_gpu_support; echo passed")
check "a GPU of this machine is accepted and shown" 'grep -q "Second GPU" <<<"$OUT" && grep -q passed <<<"$OUT"'
OUT=$(run true GPU-zzz "setup_gpu_support; echo passed")
check "an unknown GPU stops the deploy and lists the real ones" 'grep -q "UUID: GPU-aaa" <<<"$OUT" && ! grep -q passed <<<"$OUT"'

exit "$FAILED"
