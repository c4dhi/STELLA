#!/usr/bin/env bash
#
# The setup downloads kubectl and buildx for the processor it runs on (#1205).
#
# Runs the real functions from scripts/lib with uname, curl, sudo and docker
# stubbed. Downloads and installs nothing, and touches nothing outside its
# temp dir.
#
#   ./scripts/processor-downloads-test.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/stubs"

stub() { printf '#!/bin/bash\n%s\n' "$2" > "$WORK/stubs/$1"; chmod +x "$WORK/stubs/$1"; }
stub uname 'echo "$FAKE_ARCH"'
stub sudo '[[ "$1" == install ]] && { echo "$*" >> "$LOG"; cp "${@: -2:1}" "$HOME/installed"; exit; }; exit 1'
# "docker buildx" works once a plugin has been downloaded.
stub docker '[[ -s "$HOME/.docker/cli-plugins/docker-buildx" ]]'
# Serves version lists and, as a download, a script that starts or (BROKEN) doesn't.
stub curl '
url="" out=/dev/stdout
while [[ $# -gt 0 ]]; do case "$1" in -o) out="$2"; shift ;; http*) url="$1" ;; esac; shift; done
case "$url" in
    *stable.txt) echo v9.9.9 ;;
    *releases/latest) echo "\"tag_name\": \"v8.8.8\"" ;;
    *) echo "$url" >> "$LOG"; [[ -n "${OFFLINE:-}" ]] && exit 22
       printf "#!/bin/bash\nexit %s\n" "${BROKEN:-0}" > "$out" ;;
esac'

FAILED=0
check() { # name, expected text, actual text
    if [[ "$3" == *"$2"* ]]; then echo "ok   $1"; else echo "FAIL $1: expected '$2' in: $3"; FAILED=1; fi
}

# Runs one function; prints what it said, what was downloaded and its exit code.
run() { # FAKE_ARCH, function, [VAR=value ...]
    local arch="$1" fn="$2" rc=0; shift 2
    rm -rf "$WORK/home"; mkdir -p "$WORK/home"; : > "$WORK/log"
    env -i HOME="$WORK/home" PATH="$WORK/stubs:${EXTRA_PATH:-}:/usr/bin:/bin" LOG="$WORK/log" \
        FAKE_ARCH="$arch" DRY_RUN_MODE=false OS_TYPE=linux "$@" bash -c '
        for lib in colors utils environment validation build; do source "$0/scripts/lib/$lib.sh"; done
        "$1"' "$REPO" "$fn" 2>&1 || rc=$?
    cat "$WORK/log"
    echo "exit=$rc installed=$([[ -e "$WORK/home/installed" ]] && echo yes || echo no)"
}

for pair in x86_64:amd64 aarch64:arm64 arm64:arm64; do
    out=$(run "${pair%:*}" install_kubectl)
    check "kubectl on ${pair%:*}" "/v9.9.9/bin/linux/${pair#*:}/kubectl" "$out"
    check "kubectl on ${pair%:*} is installed" "exit=0 installed=yes" "$out"
    check "buildx on ${pair%:*}" "/v8.8.8/buildx-v8.8.8.linux-${pair#*:}" "$(run "${pair%:*}" setup_buildkit)"
done

check "unknown processor: says so" "no kubectl download for this processor (mips)" "$(run mips install_kubectl)"
check "unknown processor: installs nothing" "exit=1 installed=no" "$(run mips install_kubectl)"
check "a download that doesn't start is not installed" "exit=1 installed=no" "$(run aarch64 install_kubectl BROKEN=126)"
check "a failed download is not installed" "exit=1 installed=no" "$(run aarch64 install_kubectl OFFLINE=1)"

# A kubectl that is already there: replaced only when it is for another processor.
mkdir -p "$WORK/present"; EXTRA_PATH="$WORK/present"
present() { printf '%s' "$1" > "$WORK/present/kubectl"; chmod +x "$WORK/present/kubectl"; }
present $'#!/bin/bash\nexit 126\n'
check "kubectl for another processor is replaced" "installed=yes" "$(run aarch64 validate_kubectl)"
check "dry run replaces nothing" "exit=0 installed=no" "$(run aarch64 validate_kubectl DRY_RUN_MODE=true)"
present $'#!/bin/bash\nexit 1\n'
check "kubectl that fails for another reason is kept" "exit=0 installed=no" "$(run aarch64 validate_kubectl)"
present $'#!/bin/bash\nexit 0\n'
check "a working kubectl is kept" "exit=0 installed=no" "$(run aarch64 validate_kubectl)"

# The legacy builder sets no TARGETARCH, so the scripts pass it (PR 1215).
for pair in x86_64:amd64 aarch64:arm64; do
    check "legacy builder on ${pair%:*} gets TARGETARCH" "--build-arg TARGETARCH=${pair#*:}" \
        "$(run "${pair%:*}" legacy_builder_args USE_BUILDKIT=false)"
done
check "BuildKit sets TARGETARCH itself" "exit=0" "$(run x86_64 legacy_builder_args USE_BUILDKIT=true)"
check "BuildKit gets no extra argument" "none" \
    "$(run x86_64 legacy_builder_args USE_BUILDKIT=true | grep -c -- --build-arg | sed 's/^0$/none/')"
check "legacy builder on an unknown processor stops with a message" "without BuildKit" \
    "$(run mips legacy_builder_args USE_BUILDKIT=false)"
check "legacy builder on an unknown processor fails" "exit=1" "$(run mips legacy_builder_args USE_BUILDKIT=false)"
# Both docker build commands use it, and a FROM line can only read an ARG
# declared before the first FROM.
check "both docker build commands pass it" "2" \
    "$(grep -c 'legacy_args=$(legacy_builder_args) || exit 1' "$REPO/scripts/lib/build.sh")"
for df in stt-service tts-service; do
    check "$df declares TARGETARCH before its first FROM" "ARG TARGETARCH" \
        "$(sed -n '1,/^FROM/p' "$REPO/$df/Dockerfile" | grep -x 'ARG TARGETARCH')"
done

# No download names a fixed processor again.
fixed=$(cd "$REPO" && grep -nE 'https?://[^ ]*(amd64|arm64|x86_64|aarch64)' Dockerfile scripts/lib/*.sh scripts/start-k8s.sh || true)
check "no fixed processor in a download address" "none" "${fixed:-none}"

exit $FAILED
