#!/bin/bash
# =============================================================================
# validation.sh - Configuration validation (fail-fast)
# =============================================================================

# =============================================================================
# Main Validation Function
# =============================================================================

validate_configuration() {
    info "${EMOJI_GEAR} Validating configuration..."

    local errors=()

    # Required database variables
    [[ -z "${POSTGRES_DB:-}" ]] && errors+=("POSTGRES_DB")
    [[ -z "${POSTGRES_USER:-}" ]] && errors+=("POSTGRES_USER")
    [[ -z "${POSTGRES_PASSWORD:-}" ]] && errors+=("POSTGRES_PASSWORD")

    # Language model: an OpenAI key, or a custom server
    local llm_problem
    while IFS= read -r llm_problem; do
        [[ -n "$llm_problem" ]] && errors+=("$llm_problem")
    done < <(llm_config_problems)

    # Required LiveKit configuration
    [[ -z "${LIVEKIT_API_KEY:-}" ]] && errors+=("LIVEKIT_API_KEY")
    [[ -z "${LIVEKIT_API_SECRET:-}" ]] && errors+=("LIVEKIT_API_SECRET")
    [[ -z "${LIVEKIT_URL:-}" ]] && errors+=("LIVEKIT_URL")
    [[ -z "${PUBLIC_LIVEKIT_URL:-}" ]] && errors+=("PUBLIC_LIVEKIT_URL")

    # TURN validation (only if enabled)
    if [[ "${LIVEKIT_TURN_ENABLED:-false}" == "true" ]] && [[ -z "${LIVEKIT_TURN_DOMAIN:-}" ]]; then
        errors+=("LIVEKIT_TURN_DOMAIN (required when LIVEKIT_TURN_ENABLED=true)")
    fi

    # Speech providers. Both services treat an unsupported value as fatal and
    # exit at startup, so an unusable setting has to be caught here. Otherwise
    # it only shows up as a CrashLoopBackOff with no voice at all. The sets
    # below mirror stt_server.py's KNOWN_PROVIDERS and tts_server.py's
    # IMPLEMENTED_PROVIDERS; keep them in step.
    # Compared exactly as written. The services would accept another case, but
    # the image build and the init containers compare the raw value, so a
    # capitalised name would pass here and then build an image for no provider
    # at all.
    local stt_provider="${STT_PROVIDER:-sherpa}"
    local tts_provider="${TTS_PROVIDER:-piper}"

    case "$stt_provider" in
        sherpa|whisper|azure) ;;
        *) errors+=("STT_PROVIDER='${STT_PROVIDER}' is not a provider stt-service implements (expected: sherpa, whisper, azure)") ;;
    esac

    case "$tts_provider" in
        piper|kokoro|chatterbox|qwen3|azure|auto) ;;
        elevenlabs)
            errors+=("TTS_PROVIDER=elevenlabs has no provider implementation in tts-service (expected: piper, kokoro, chatterbox, qwen3, azure, auto)")
            ;;
        *) errors+=("TTS_PROVIDER='${TTS_PROVIDER}' is not a provider tts-service implements (expected: piper, kokoro, chatterbox, qwen3, azure, auto)") ;;
    esac

    # Azure AI Speech runs on the deployer's own resource: key and region have
    # no default, and there is no fallback engine. Both services refuse to
    # start without them, so a missing one is caught here. Only the name is
    # ever reported, never a value.
    if [[ "$stt_provider" == "azure" || "$tts_provider" == "azure" ]]; then
        [[ -z "${AZURE_SPEECH_KEY:-}" ]] && errors+=("AZURE_SPEECH_KEY (required when STT_PROVIDER or TTS_PROVIDER is azure)")
        [[ -z "${AZURE_SPEECH_REGION:-}" ]] && errors+=("AZURE_SPEECH_REGION (required when STT_PROVIDER or TTS_PROVIDER is azure)")
    fi
    # Azure recognises one locale at a time and cannot detect the language. A
    # session deployed with "Auto", the deploy dialog's default, declares none,
    # and without a fallback locale its stream fails at the first utterance.
    if [[ "$stt_provider" == "azure" && -z "${AZURE_STT_LOCALE:-}" ]]; then
        errors+=("AZURE_STT_LOCALE (required when STT_PROVIDER is azure: the locale for sessions deployed with language Auto, e.g. de-CH)")
    fi

    # Encryption key validation (required in production, recommended in local)
    if [[ -z "${ENV_VAR_ENCRYPTION_KEY:-}" ]]; then
        if [[ "$NODE_ENV" == "production" ]]; then
            errors+=("ENV_VAR_ENCRYPTION_KEY (required in production for secure env var storage)")
        else
            warning "ENV_VAR_ENCRYPTION_KEY not set - environment variables will NOT be encrypted"
            echo -e "   ${DIM}Generate with: openssl rand -hex 32${NC}"
        fi
    elif [[ ${#ENV_VAR_ENCRYPTION_KEY} -ne 64 ]]; then
        errors+=("ENV_VAR_ENCRYPTION_KEY must be 64 hex characters (32 bytes). Generate with: openssl rand -hex 32")
    fi

    # Report errors
    if [[ ${#errors[@]} -gt 0 ]]; then
        # Not only missing values: a variable can also be set to something no
        # service implements.
        error "Configuration problems found:"
        for var in "${errors[@]}"; do
            echo -e "   ${RED}${BULLET}${NC} $var"
        done
        echo ""
        if [[ "$NODE_ENV" == "production" ]]; then
            echo -e "   ${DIM}Configure these in .env.production${NC}"
        else
            echo -e "   ${DIM}Configure these in .env.local${NC}"
        fi
        exit 1
    fi

    # Validate Docker
    validate_docker

    # Validate kubectl
    validate_kubectl

    # Validate Node.js (required for Prisma migrations)
    validate_nodejs

    # Validate ports (in local mode)
    if [[ "$NODE_ENV" != "production" ]]; then
        validate_ports
    fi

    success "Configuration valid"
}

# =============================================================================
# Docker Validation
# =============================================================================

validate_docker() {
    if ! docker info >/dev/null 2>&1; then
        error "Docker is not running"

        if [[ "$OS_TYPE" == "macos" ]]; then
            echo ""
            echo -e "   ${DIM}Start OrbStack or Docker Desktop${NC}"
        else
            echo ""
            echo -e "   ${DIM}Start Docker:${NC}"
            echo -e "   ${DIM}  sudo systemctl start docker${NC}"
            echo -e "   ${DIM}  sudo usermod -aG docker \$USER${NC}"
        fi
        exit 1
    fi

    verbose "Docker: running"
}

# =============================================================================
# Kubectl Validation
# =============================================================================

validate_kubectl() {
    if ! command_exists kubectl; then
        if [[ "$DRY_RUN_MODE" == "true" ]]; then
            warning "kubectl not installed (dry-run mode, continuing)"
            return
        fi

        info "Installing kubectl..."
        install_kubectl
    elif kubectl_is_for_other_processor; then
        if [[ "$DRY_RUN_MODE" == "true" ]]; then
            warning "kubectl is built for another processor (dry-run mode, continuing)"
            return
        fi

        info "The installed kubectl is built for another processor. Replacing it..."
        install_kubectl
    fi

    verbose "kubectl: $(kubectl version --client --short 2>/dev/null || echo 'installed')"
}

# =============================================================================
# Node.js Validation (required for Prisma migrations)
# =============================================================================

validate_nodejs() {
    # Check for Node.js
    if ! command_exists node; then
        error "Node.js is not installed (required for database migrations)"
        echo ""
        echo -e "   ${DIM}Install Node.js:${NC}"
        if [[ "$OS_TYPE" == "macos" ]]; then
            echo -e "   ${DIM}  brew install node${NC}"
        else
            echo -e "   ${DIM}  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -${NC}"
            echo -e "   ${DIM}  sudo apt-get install -y nodejs${NC}"
        fi
        exit 1
    fi

    # Check for npm/npx
    if ! command_exists npx; then
        error "npx is not available (usually installed with Node.js)"
        echo ""
        echo -e "   ${DIM}Reinstall Node.js to get npm/npx${NC}"
        exit 1
    fi

    # Check for node_modules (Prisma must be installed)
    if [[ ! -d "$PROJECT_DIR/node_modules" ]]; then
        error "Node modules not installed"
        echo ""
        echo -e "   ${DIM}Run: cd $PROJECT_DIR && npm install${NC}"
        exit 1
    fi

    # Check specifically for Prisma
    if [[ ! -d "$PROJECT_DIR/node_modules/prisma" && ! -d "$PROJECT_DIR/node_modules/.prisma" ]]; then
        error "Prisma is not installed in node_modules"
        echo ""
        echo -e "   ${DIM}Run: cd $PROJECT_DIR && npm install${NC}"
        exit 1
    fi

    local node_version
    node_version=$(node --version 2>/dev/null || echo "unknown")
    verbose "Node.js: $node_version"
}

# Bash answers 126 when a file exists but the machine cannot run it. Any other
# failure, such as K3s's kubectl not reading its config, is not our business.
kubectl_is_for_other_processor() {
    local rc=0
    kubectl version --client >/dev/null 2>&1 || rc=$?
    [[ $rc -eq 126 ]]
}

install_kubectl() {
    if [[ "$OS_TYPE" == "macos" ]]; then
        if command_exists brew; then
            brew install kubectl >/dev/null 2>&1
        else
            error "kubectl not found. Install with: brew install kubectl"
            exit 1
        fi
    else
        # Linux: Download from official source
        local arch version file
        if ! arch=$(download_arch); then
            error "There is no kubectl download for this processor ($(uname -m)). Install kubectl yourself, then run this again."
            exit 1
        fi
        file=$(mktemp ./kubectl.XXXXXX)
        # Run it before installing it: a file that doesn't start here must not
        # end up in /usr/local/bin, where the next run would take it for kubectl.
        if ! version=$(curl -fsSL https://dl.k8s.io/release/stable.txt) \
            || ! curl -fsSL "https://dl.k8s.io/release/${version}/bin/linux/${arch}/kubectl" -o "$file" \
            || ! chmod +x "$file" \
            || ! "$file" version --client >/dev/null 2>&1; then
            rm -f "$file"
            error "Could not download a working kubectl for linux/${arch}. Check the internet connection, or install kubectl yourself."
            exit 1
        fi
        sudo install -o root -g root -m 0755 "$file" /usr/local/bin/kubectl
        rm -f "$file"
        hash -r
    fi
}

# =============================================================================
# Port Validation
# =============================================================================

validate_ports() {
    local ports_to_check=(8080 3000)
    local blocked_ports=()

    for port in "${ports_to_check[@]}"; do
        if ! port_available "$port"; then
            blocked_ports+=("$port")
        fi
    done

    if [[ ${#blocked_ports[@]} -gt 0 ]]; then
        warning "Ports in use: ${blocked_ports[*]}"
        verbose "Port-forwards may conflict with existing services"
    fi
}

# =============================================================================
# Build Prerequisites
# =============================================================================

validate_build_prerequisites() {
    # Check disk space
    local available_space
    if [[ "$OS_TYPE" == "macos" ]]; then
        available_space=$(df -g "$TEMP_DIR" | awk 'NR==2 {print $4}')
    else
        available_space=$(df -BG "$TEMP_DIR" | awk 'NR==2 {print $4}' | tr -d 'G')
    fi

    if [[ "${available_space:-0}" -lt 5 ]]; then
        warning "Low disk space: ${available_space}GB available in $TEMP_DIR"
        # That command also deletes other software's images.
        [[ "${SHARED_HOST:-false}" == "true" ]] \
            || echo -e "   ${DIM}Consider running: docker system prune -af${NC}"
    fi

    verbose "Disk space: ${available_space}GB available"

    # Check Docker BuildKit
    if docker buildx version >/dev/null 2>&1; then
        verbose "BuildKit: available"
    else
        verbose "BuildKit: not available (using legacy builder)"
    fi
}

# =============================================================================
# K3s Prerequisites
# =============================================================================

validate_k3s_prerequisites() {
    if [[ "$OS_TYPE" == "linux" ]]; then
        # Check if K3s is installed
        if ! command_exists k3s; then
            verbose "K3s not installed, will install during setup"
            return 0
        fi

        # Check if K3s is running
        if ! sudo systemctl is-active --quiet k3s 2>/dev/null; then
            verbose "K3s installed but not running"
            return 0
        fi

        verbose "K3s: running"
    else
        # macOS: Check for OrbStack k3s context
        if kubectl config get-contexts 2>/dev/null | grep -q "orbstack"; then
            verbose "K3s context: orbstack"
        else
            verbose "K3s context: will auto-detect"
        fi
    fi
}
