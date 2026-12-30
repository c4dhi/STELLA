#!/bin/bash
# =============================================================================
# variables.sh - Variable definitions and metadata for configuration wizard
# =============================================================================
# Compatible with bash 3.2+ (macOS default)
# Uses functions instead of associative arrays for compatibility
# =============================================================================

# =============================================================================
# Variable Categories (in wizard display order)
# =============================================================================

VAR_CATEGORIES=(
    "database"
    "security"
    "livekit"
    "ai_apis"
    "stt"
    "tts"
    "gpu"
    "kubernetes"
    "production"
)

# Get category display name
get_category_name() {
    case "$1" in
        database)    echo "Database Configuration" ;;
        security)    echo "Security Settings" ;;
        livekit)     echo "LiveKit WebRTC" ;;
        ai_apis)     echo "AI API Keys" ;;
        stt)         echo "Speech-to-Text" ;;
        tts)         echo "Text-to-Speech" ;;
        gpu)         echo "GPU Acceleration" ;;
        kubernetes)  echo "Kubernetes Settings" ;;
        production)  echo "Production Settings" ;;
        credentials) echo "Essential Credentials" ;;
        *)           echo "$1" ;;
    esac
}

# Get category icon
get_category_icon() {
    case "$1" in
        database)    echo "🗄️" ;;
        security)    echo "🔐" ;;
        livekit)     echo "🌐" ;;
        ai_apis)     echo "🤖" ;;
        stt)         echo "🎤" ;;
        tts)         echo "🔊" ;;
        gpu)         echo "⚡" ;;
        kubernetes)  echo "☸️" ;;
        production)  echo "🚀" ;;
        credentials) echo "🔑" ;;
        *)           echo "⚙️" ;;
    esac
}

# Get category description
get_category_description() {
    case "$1" in
        database)    echo "Configure PostgreSQL database connection" ;;
        security)    echo "JWT tokens and encryption keys" ;;
        livekit)     echo "WebRTC server for real-time voice" ;;
        ai_apis)     echo "OpenAI and other API credentials" ;;
        stt)         echo "Speech recognition settings" ;;
        tts)         echo "Voice synthesis settings" ;;
        gpu)         echo "CUDA and GPU acceleration" ;;
        kubernetes)  echo "K8s namespace and DNS settings" ;;
        production)  echo "Production domain and TURN server" ;;
        credentials) echo "API keys and secrets required to run" ;;
        *)           echo "" ;;
    esac
}

# =============================================================================
# Variable Metadata
# Format: "category|type|required|default_local|default_prod|description|options|generator"
# =============================================================================

# Get metadata for a variable
# Returns pipe-separated: category|type|required|default_local|default_prod|description|options|generator
get_var_metadata() {
    case "$1" in
        # --- DATABASE ---
        POSTGRES_DB)           echo "database|text|both|session_management|session_management|PostgreSQL database name||" ;;
        POSTGRES_USER)         echo "database|text|both|postgres|postgres|PostgreSQL username||" ;;
        POSTGRES_PASSWORD)     echo "database|password|both|||Secure database password||openssl rand -hex 24" ;;

        # --- SECURITY ---
        JWT_SECRET)            echo "security|generated|both|||JWT signing secret (64+ chars)||openssl rand -base64 48" ;;
        ENV_VAR_ENCRYPTION_KEY) echo "security|generated|both|||Encryption key for stored env vars (64 hex chars)||openssl rand -hex 32" ;;

        # --- LIVEKIT ---
        LIVEKIT_API_KEY)       echo "livekit|text|both|devkey||LiveKit API key||openssl rand -hex 8" ;;
        LIVEKIT_API_SECRET)    echo "livekit|password|both|devsecret_devsecret_devsecret_32!!||LiveKit API secret||openssl rand -hex 24" ;;
        LIVEKIT_URL)           echo "livekit|text|both|ws://host.docker.internal:7880||Internal LiveKit URL the STELLA pods connect to (NOT localhost)||" ;;
        PUBLIC_LIVEKIT_URL)    echo "livekit|text|both|ws://localhost:7880||Public LiveKit URL browsers connect to (wss://your-domain in prod)||" ;;
        LIVEKIT_TURN_ENABLED)  echo "livekit|boolean|optional|false|true|Enable TURN server for NAT traversal||" ;;
        LIVEKIT_TURN_DOMAIN)   echo "livekit|text|optional|||TURN server domain (e.g. turn.example.com)||" ;;

        # --- AI APIs ---
        # Language model for the server's own AI features. OPENAI_API_KEY and
        # the CUSTOM_LLM_* variables are asked and required depending on
        # LLM_PROVIDER; see should_skip_wizard_var and
        # is_var_required_by_selection.
        LLM_PROVIDER)          echo "ai_apis|select|optional|openai|openai|Language model service: OpenAI, or custom for your own server (LiteLLM, vLLM, Ollama)|openai,custom|" ;;
        OPENAI_API_KEY)        echo "ai_apis|password|optional|||OpenAI API key (required when LLM_PROVIDER is openai)||" ;;
        CUSTOM_LLM_BASE_URL)   echo "ai_apis|text|optional|||Address of your language model server, usually ending in /v1||" ;;
        CUSTOM_LLM_API_KEY)    echo "ai_apis|password|optional|||Key for that server (empty if it needs none)||" ;;
        CUSTOM_LLM_MODEL)      echo "ai_apis|text|optional|||Model name on that server||" ;;
        CUSTOM_LLM_REASONING_EFFORT) echo "ai_apis|text|optional|||How much a reasoning model may think, e.g. none or low (empty: model default)||" ;;
        CUSTOM_LLM_EXTRA_TOKENS) echo "ai_apis|text|optional|0|0|Tokens added to every limit, for a model that thinks before it answers||" ;;
        OPENAI_PLAN_GENERATOR_API_KEY) echo "ai_apis|password|optional|||Separate OpenAI key for plan generation||" ;;
        ELEVENLABS_API_KEY)    echo "ai_apis|password|optional|||ElevenLabs API key (for premium TTS)||" ;;

        # --- STT ---
        # Must stay in step with stt_server.py's KNOWN_PROVIDERS: an
        # STT_PROVIDER outside that set is fatal at pod start, not a fallback.
        STT_PROVIDER)          echo "stt|select|optional|sherpa|whisper|Speech-to-text engine|sherpa,whisper,azure|" ;;
        # Azure recognises one locale at a time and cannot detect the language,
        # so a session deployed with "Auto" (no declared language) needs this.
        # Asked and required only when STT_PROVIDER=azure; see
        # should_skip_wizard_var and is_var_required_by_selection.
        AZURE_STT_LOCALE)      echo "stt|text|optional|de-CH|de-CH|Azure locale for sessions deployed with language Auto, e.g. de-CH. A language chosen in the deploy dialog or declared by the plan always wins||" ;;
        WHISPER_MODEL)         echo "stt|select|optional|base.en|large-v3|Whisper model size|tiny.en,base.en,small.en,medium.en,tiny,base,small,medium,turbo,large-v3|" ;;
        WHISPER_DEVICE)        echo "stt|select|optional|cpu|cuda|Whisper compute device|cpu,cuda|" ;;
        WHISPER_COMPUTE_TYPE)  echo "stt|select|optional|int8|float16|Whisper precision|int8,float16,float32|" ;;
        WHISPER_BEAM_SIZE)     echo "stt|text|optional|5|3|Whisper beam search size||" ;;
        WHISPER_LANGUAGE)      echo "stt|text|optional|||Language code (empty for auto-detect)||" ;;
        VAD_THRESHOLD)         echo "stt|text|optional|0.5|0.35|Voice activity detection threshold (0-1)||" ;;
        VAD_SILENCE_DURATION_MS) echo "stt|text|optional|800|500|Silence before MAYBE_ENDING state (ms)||" ;;
        VAD_CONTINUATION_WINDOW_MS) echo "stt|text|optional|1000|600|Time for speech to resume in MAYBE_ENDING (ms)||" ;;
        VAD_MAX_ENDPOINTING_DELAY_MS) echo "stt|text|optional|2000|2000|Ceiling on time in MAYBE_ENDING (ms), never below the continuation window||" ;;
        VAD_MIN_SPEECH_MS)     echo "stt|text|optional|500|200|Min speech duration (ms)||" ;;
        VAD_MAX_SPEECH_DURATION_MS) echo "stt|text|optional|30000|30000|Force endpoint after this speech duration (ms)||" ;;
        VAD_AUDIO_INACTIVITY_TIMEOUT_MS) echo "stt|text|optional|1500|1500|Force endpoint on audio inactivity (ms)||" ;;
        VAD_RMS_THRESHOLD)     echo "stt|text|optional|0.008|0.01|Energy gate for background noise filtering||" ;;
        PARTIAL_INTERVAL_MS)   echo "stt|text|optional|1000|500|Partial transcript interval (ms)||" ;;
        BARGE_IN_MIN_SPEECH_MS) echo "stt|text|optional|600|400|Voiced audio before an utterance interrupts the agent (ms)||" ;;
        STT_DECODE_DIAGNOSTICS) echo "stt|text|optional|0|0|Extra GPU decodes for STT metrics: 0 or 1||" ;;

        # --- TTS ---
        # Must stay in step with tts_server.py's IMPLEMENTED_PROVIDERS. Note
        # what is NOT here: `elevenlabs` has no provider implementation in
        # tts-service, and selecting it is fatal at startup, not a fallback to
        # Piper, so the picker must not offer it.
        TTS_PROVIDER)          echo "tts|select|optional|piper|kokoro|Text-to-speech engine|piper,kokoro,chatterbox,qwen3,azure,auto|" ;;
        # Azure AI Speech: one resource backs BOTH services, so these two are
        # asked whenever either provider is azure, and are then required. They
        # have no default on purpose: whoever turns Azure on uses their own
        # resource. They sit in the TTS section because it is walked after the
        # STT one, so both provider answers exist by then (see
        # should_skip_wizard_var and is_var_required_by_selection).
        AZURE_SPEECH_KEY)      echo "tts|password|optional|||Key of your Azure AI Speech resource (used by STT and TTS)||" ;;
        AZURE_SPEECH_REGION)   echo "tts|text|optional|||Azure region of that Speech resource, e.g. westeurope||" ;;
        ELEVENLABS_VOICE_ID)   echo "tts|text|optional|Xb7hH8MSUJpSbSDYk0k2|Xb7hH8MSUJpSbSDYk0k2|ElevenLabs voice ID||" ;;
        ELEVENLABS_MODEL_ID)   echo "tts|text|optional|eleven_turbo_v2_5|eleven_turbo_v2_5|ElevenLabs model||" ;;
        ELEVENLABS_STABILITY)  echo "tts|text|optional|0.5|0.5|Voice stability (0-1)||" ;;
        ELEVENLABS_SIMILARITY_BOOST) echo "tts|text|optional|0.8|0.8|Voice similarity boost (0-1)||" ;;
        QWEN3_MODEL_ID)        echo "tts|select|optional|Qwen/Qwen3-TTS-12Hz-0.6B-Base|Qwen/Qwen3-TTS-12Hz-0.6B-Base|Qwen3-TTS model variant. STELLA clones voices from reference clips, which ONLY the -Base models support. 0.6B-Base = fastest (~2GB VRAM, ~156ms TTFA on 4090). 1.7B-Base = higher quality (~5GB VRAM). The CustomVoice / VoiceDesign variants use different APIs and cannot do reference-clip cloning, so they are not offered here.|Qwen/Qwen3-TTS-12Hz-0.6B-Base,Qwen/Qwen3-TTS-12Hz-1.7B-Base|" ;;
        HF_TOKEN)              echo "tts|password|optional|||HuggingFace access token (hf_...) for downloading Qwen3-TTS weights. Get one at https://huggingface.co/settings/tokens. Usually optional for Apache-2.0 models, but supplied here in case HF rate-limits anonymous downloads on the init container.||" ;;
        # QWEN3_REF_AUDIO / QWEN3_LANGUAGE are intentionally NOT prompted here.
        # Voice + language are selected per-agent (deploy UI -> TTS_VOICE /
        # TTS_LANGUAGE) against the voices.json registry on the PVC. These two
        # remain as defaulted env fallbacks (set in environment.sh / deploy.sh:
        # /models/qwen3/ref_audio.mp3 and Auto) so deployments still work and
        # operators can override via the ConfigMap, but they are no longer a
        # competing source of truth in the wizard.
        QWEN3_CHUNK_SIZE)      echo "tts|text|optional|2|2|Codec frames per streamed yield (12Hz codec rate). 2 ≈ 167ms audio per yield, low TTFB. Drop to 1 for absolute minimum TTFB at the cost of more decoder calls.||" ;;
        QWEN3_DTYPE)           echo "tts|select|optional|bfloat16|bfloat16|Model weight dtype. bfloat16 on Ampere+ (A10/A100/L4/4090/H100). float16 on older cards without bf16 (V100/T4). float32 only for debugging.|bfloat16,float16,float32|" ;;

        # --- KEEP WARM (STT + TTS) ---
        STELLA_MODEL_KEEP_WARM) echo "gpu|boolean|optional|true|true|Keep the speech-recognition and voice models warm in the background so the first sentence after an idle spell is not slow. Costs a short inference every few minutes||" ;;

        # --- GPU ---
        ENABLE_GPU)            echo "gpu|boolean|optional|false|true|Enable CUDA GPU acceleration||" ;;
        SPEECH_GPU_UUID)       echo "gpu|text|optional|||Run speech recognition and voice on this GPU only, e.g. when a language model uses the others. ID from \`nvidia-smi -L\` (GPU-...); blank = all GPUs||" ;;
        ONNX_PROVIDER)         echo "gpu|select|optional|CPUExecutionProvider|CUDAExecutionProvider,CPUExecutionProvider|ONNX Runtime provider|CPUExecutionProvider,CUDAExecutionProvider+CPUExecutionProvider|" ;;

        # --- KUBERNETES ---
        KUBERNETES_NAMESPACE)  echo "kubernetes|text|optional|ai-agents|ai-agents|K8s namespace for deployment||" ;;
        CUSTOM_DNS_SERVERS)    echo "kubernetes|text|optional||8.8.8.8 8.8.4.4|Custom DNS servers to bypass SSL inspection||" ;;
        AUTO_DETECT_K8S_DNS)   echo "kubernetes|boolean|optional|false|false|Auto-detect CoreDNS IP||" ;;
        KUBERNETES_DNS_NAMESERVER) echo "kubernetes|text|optional|10.96.0.10|10.96.0.10|Fallback K8s DNS IP||" ;;

        # --- PRODUCTION ---
        PRODUCTION_DOMAIN)     echo "production|text|production|||Your production domain (e.g. example.com); used only to derive PUBLIC_*_URL when those are left blank||" ;;
        PUBLIC_FRONTEND_URL)   echo "production|text|optional|||Full public URL browsers load the UI from (e.g. https://stella.example.org). Blank = derive https://PRODUCTION_DOMAIN. Also becomes the backend CORS origin.||" ;;
        PUBLIC_API_URL)        echo "production|text|optional|||Full public URL of the backend API (e.g. https://backend.example.org). Blank = derive https://backend.PRODUCTION_DOMAIN. May be a completely different domain than the frontend.||" ;;
        STELLA_DATA_ROOT)      echo "production|text|optional|||Base dir for all heavy storage (Docker, K3s images, model/DB volumes); blank = system defaults||" ;;
        SHARED_HOST)           echo "production|boolean|optional|false|false|Other software uses Docker or the GPU on this machine too: STELLA then removes only its own images and leaves Docker's and NVIDIA's settings alone||" ;;
        STELLA_AI_TEMP_DIR)    echo "production|text|optional|||Temp dir for builds/logs; blank = STELLA_DATA_ROOT/tmp or /tmp||" ;;

        *) echo "" ;;
    esac
}

# List of all known variables
ALL_VARIABLES=(
    "POSTGRES_DB"
    "POSTGRES_USER"
    "POSTGRES_PASSWORD"
    "JWT_SECRET"
    "ENV_VAR_ENCRYPTION_KEY"
    "LIVEKIT_API_KEY"
    "LIVEKIT_API_SECRET"
    "LIVEKIT_URL"
    "PUBLIC_LIVEKIT_URL"
    "LIVEKIT_TURN_ENABLED"
    "LIVEKIT_TURN_DOMAIN"
    "LLM_PROVIDER"
    "OPENAI_API_KEY"
    "CUSTOM_LLM_BASE_URL"
    "CUSTOM_LLM_API_KEY"
    "CUSTOM_LLM_MODEL"
    "CUSTOM_LLM_REASONING_EFFORT"
    "CUSTOM_LLM_EXTRA_TOKENS"
    "OPENAI_PLAN_GENERATOR_API_KEY"
    "ELEVENLABS_API_KEY"
    "STT_PROVIDER"
    "AZURE_STT_LOCALE"
    "WHISPER_MODEL"
    "WHISPER_DEVICE"
    "WHISPER_COMPUTE_TYPE"
    "WHISPER_BEAM_SIZE"
    "WHISPER_LANGUAGE"
    "VAD_THRESHOLD"
    "VAD_SILENCE_DURATION_MS"
    "VAD_CONTINUATION_WINDOW_MS"
    "VAD_MAX_ENDPOINTING_DELAY_MS"
    "VAD_MIN_SPEECH_MS"
    "VAD_MAX_SPEECH_DURATION_MS"
    "VAD_AUDIO_INACTIVITY_TIMEOUT_MS"
    "VAD_RMS_THRESHOLD"
    "PARTIAL_INTERVAL_MS"
    "BARGE_IN_MIN_SPEECH_MS"
    "STT_DECODE_DIAGNOSTICS"
    "TTS_PROVIDER"
    "AZURE_SPEECH_KEY"
    "AZURE_SPEECH_REGION"
    "ELEVENLABS_VOICE_ID"
    "ELEVENLABS_MODEL_ID"
    "ELEVENLABS_STABILITY"
    "ELEVENLABS_SIMILARITY_BOOST"
    "QWEN3_MODEL_ID"
    "HF_TOKEN"
    "QWEN3_CHUNK_SIZE"
    "QWEN3_DTYPE"
    "STELLA_MODEL_KEEP_WARM"
    "ENABLE_GPU"
    "SPEECH_GPU_UUID"
    "ONNX_PROVIDER"
    "KUBERNETES_NAMESPACE"
    "CUSTOM_DNS_SERVERS"
    "AUTO_DETECT_K8S_DNS"
    "KUBERNETES_DNS_NAMESERVER"
    "PRODUCTION_DOMAIN"
    "PUBLIC_FRONTEND_URL"
    "PUBLIC_API_URL"
    "STELLA_DATA_ROOT"
    "SHARED_HOST"
    "STELLA_AI_TEMP_DIR"
)

# =============================================================================
# Helper Functions
# =============================================================================

# Get metadata field for a variable
# Usage: get_var_meta "VAR_NAME" "field_name"
get_var_meta() {
    local var_name="$1"
    local field="$2"
    local meta
    meta=$(get_var_metadata "$var_name")

    if [[ -z "$meta" ]]; then
        echo ""
        return 1
    fi

    # Parse pipe-separated fields
    local IFS='|'
    set -- $meta

    case "$field" in
        category)      echo "${1:-}" ;;
        type)          echo "${2:-}" ;;
        required)      echo "${3:-}" ;;
        default_local) echo "${4:-}" ;;
        default_prod)  echo "${5:-}" ;;
        description)   echo "${6:-}" ;;
        options)       echo "${7:-}" ;;
        generator)     echo "${8:-}" ;;
        *)             echo "" ;;
    esac
}

# Extended, multi-line help for variables that need more than the one-line
# description (which doubles as the .env comment). Printed by the wizard above
# the input prompt. Echoes nothing for variables without extended help.
# Usage: get_var_help "VAR_NAME"  (each line is emitted separately)
get_var_help() {
    case "$1" in
        LIVEKIT_URL)
            echo "The address STELLA's Kubernetes pods use to reach LiveKit."
            echo "Pods cannot use 'localhost' — inside a pod that points at the pod"
            echo "itself, not at the host running LiveKit."
            echo "• Same machine (LiveKit + STELLA on one server): use this host's"
            echo "  LAN IP, e.g. ws://10.0.0.5:7880  — never localhost / 127.0.0.1."
            echo "• Separate machine: use that server's IP or hostname."
            ;;
        PUBLIC_LIVEKIT_URL)
            echo "The address end-user browsers use to reach LiveKit — usually a"
            echo "public TLS domain in front of your reverse proxy, e.g."
            echo "wss://livekit.example.com. Browsers need 'wss://' (secure) in"
            echo "production; plain 'ws://' only works for local development."
            ;;
        LIVEKIT_TURN_DOMAIN)
            echo "Public domain of the TURN server used for NAT traversal when a"
            echo "direct browser↔LiveKit connection fails, e.g. turn.example.com."
            echo "Required when TURN is enabled."
            ;;
        PUBLIC_FRONTEND_URL)
            echo "The public URL where end users open the STELLA UI, e.g."
            echo "https://stella.example.org or https://frontend.example.org."
            echo "This also becomes the backend's CORS origin, so it must match"
            echo "exactly what shows in the browser address bar."
            echo "Leave BLANK to derive https://<PRODUCTION_DOMAIN> (the apex)."
            ;;
        PUBLIC_API_URL)
            echo "The public URL of the backend API the browser calls, e.g."
            echo "https://backend.example.org. It can live on a COMPLETELY"
            echo "different domain than the frontend — they need not share a base."
            echo "Leave BLANK to derive https://backend.<PRODUCTION_DOMAIN>."
            ;;
        STELLA_DATA_ROOT)
            echo "Where all the heavy storage lives: Docker build cache + images,"
            echo "the K3s/containerd image store, and the model/database volumes."
            echo "• Leave BLANK to use system defaults (/var/lib/docker,"
            echo "  /var/lib/rancher/k3s, /tmp) — always works, no setup needed."
            echo "• Set to a mounted disk (e.g. /mnt/stella) to run everything"
            echo "  from there when the internal disk is too small. STELLA then"
            echo "  points Docker's data-root and K3s's --data-dir at it."
            echo "Note: relocating only takes effect on a FRESH Docker/K3s install;"
            echo "an already-installed K3s keeps its current location."
            ;;
    esac
}

# Get all variables in a category
# Usage: get_category_vars "database"
get_category_vars() {
    local category="$1"

    for var_name in "${ALL_VARIABLES[@]}"; do
        local var_cat
        var_cat=$(get_var_meta "$var_name" "category")
        if [[ "$var_cat" == "$category" ]]; then
            echo "$var_name"
        fi
    done
}

# Return 0 (true) when a variable should be skipped in the wizard given the
# currently-selected values. Provider-specific knobs are noise unless the
# user picked that provider — most importantly, the CC-BY-NC license
# acknowledgement should only appear when the user has actually chosen
# Qwen3. The caller passes the current TTS_PROVIDER value, and STT_PROVIDER
# for what hangs off both, and LLM_PROVIDER, so this helper works for both
# wizard implementations.
# Usage: should_skip_wizard_var "VAR_NAME" "current_tts_provider" ["current_stt_provider" ["current_llm_provider"]]
should_skip_wizard_var() {
    local var_name="$1"
    local tts_provider="${2:-}"
    local stt_provider="${3:-}"
    local llm_provider="${4:-openai}"

    case "$var_name" in
        OPENAI_API_KEY|OPENAI_PLAN_GENERATOR_API_KEY)
            [[ "$llm_provider" == "custom" ]] && return 0
            ;;
        CUSTOM_LLM_*)
            [[ "$llm_provider" != "custom" ]] && return 0
            ;;
        QWEN3_*)
            [[ "$tts_provider" != "qwen3" ]] && return 0
            ;;
        HF_TOKEN)
            [[ "$tts_provider" != "qwen3" ]] && return 0
            ;;
        ELEVENLABS_API_KEY|ELEVENLABS_VOICE_ID|ELEVENLABS_MODEL_ID|ELEVENLABS_STABILITY|ELEVENLABS_SIMILARITY_BOOST)
            [[ "$tts_provider" != "elevenlabs" ]] && return 0
            ;;
        # One Azure Speech resource serves both services, so its key and
        # region are asked as soon as EITHER provider is azure.
        AZURE_SPEECH_KEY|AZURE_SPEECH_REGION)
            [[ "$tts_provider" != "azure" && "$stt_provider" != "azure" ]] && return 0
            ;;
        # Recognition only: synthesis takes its language from each request.
        AZURE_STT_LOCALE)
            [[ "$stt_provider" != "azure" ]] && return 0
            ;;
    esac
    return 1
}

# Return 0 (true) when the currently-selected values make a variable required
# that is optional on its own. Azure's key and region are the case: they have
# no default and there is no fallback engine, so with either provider on azure
# an empty value cannot work. The language model is the other: an OpenAI key,
# or a custom server's address and model.
# Usage: is_var_required_by_selection "VAR_NAME" "current_tts_provider" "current_stt_provider" ["current_llm_provider"]
is_var_required_by_selection() {
    local var_name="$1"
    local tts_provider="${2:-}"
    local stt_provider="${3:-}"
    local llm_provider="${4:-openai}"

    case "$var_name" in
        OPENAI_API_KEY)
            [[ "$llm_provider" != "custom" ]] && return 0
            ;;
        CUSTOM_LLM_BASE_URL|CUSTOM_LLM_MODEL)
            [[ "$llm_provider" == "custom" ]] && return 0
            ;;
        AZURE_SPEECH_KEY|AZURE_SPEECH_REGION)
            [[ "$tts_provider" == "azure" || "$stt_provider" == "azure" ]] && return 0
            ;;
        # Without it every session deployed with "Auto", the deploy dialog's
        # default, fails at its first utterance.
        AZURE_STT_LOCALE)
            [[ "$stt_provider" == "azure" ]] && return 0
            ;;
    esac
    return 1
}

# Check if variable is required for given environment
# Usage: is_var_required "VAR_NAME" "local|production"
is_var_required() {
    local var_name="$1"
    local env="$2"
    local required
    required=$(get_var_meta "$var_name" "required")

    case "$required" in
        both)       return 0 ;;
        production) [[ "$env" == "production" ]] && return 0 ;;
        optional)   return 1 ;;
    esac
    return 1
}

# Get default value for variable based on environment
# Usage: get_var_default "VAR_NAME" "local|production"
get_var_default() {
    local var_name="$1"
    local env="$2"

    if [[ "$env" == "production" ]]; then
        local prod_default
        prod_default=$(get_var_meta "$var_name" "default_prod")
        if [[ -n "$prod_default" ]]; then
            echo "$prod_default"
            return
        fi
    fi

    # Fall back to local default
    get_var_meta "$var_name" "default_local"
}

# Get all required variables for an environment
# Usage: get_required_vars "local|production"
get_required_vars() {
    local env="$1"

    for var_name in "${ALL_VARIABLES[@]}"; do
        if is_var_required "$var_name" "$env"; then
            echo "$var_name"
        fi
    done
}

# Get options as array for select type
# Usage: get_var_options "STT_PROVIDER"
get_var_options() {
    local var_name="$1"
    local options_str
    options_str=$(get_var_meta "$var_name" "options")

    if [[ -n "$options_str" ]]; then
        echo "$options_str" | tr ',' '\n'
    fi
}

# Generate value for generated type
# Usage: generate_var_value "JWT_SECRET"
generate_var_value() {
    local var_name="$1"
    local generator
    generator=$(get_var_meta "$var_name" "generator")

    if [[ -n "$generator" ]]; then
        eval "$generator" 2>/dev/null
    fi
}

# Get description for a select option
# Usage: get_option_description "STT_PROVIDER" "sherpa"
get_option_description() {
    local var_name="$1"
    local option="$2"

    case "${var_name}:${option}" in
        # STT Provider
        STT_PROVIDER:sherpa)  echo "Lightweight CPU model (~180MB, fast startup)" ;;
        STT_PROVIDER:whisper) echo "GPU-accelerated (large-v3 ~3GB, best accuracy)" ;;
        STT_PROVIDER:azure)   echo "Azure AI Speech, cloud (your own key and region; billed; no local fallback)" ;;

        # TTS Provider
        TTS_PROVIDER:piper)      echo "Fast local TTS via Piper (CPU-friendly)" ;;
        TTS_PROVIDER:kokoro)     echo "Fast local TTS (50-100ms, GPU-accelerated)" ;;
        TTS_PROVIDER:chatterbox) echo "Local multilingual TTS (EN/DE, GPU recommended)" ;;
        TTS_PROVIDER:qwen3)      echo "Real-time Qwen3-TTS via faster-qwen3-tts (GPU required; Apache-2.0 weights, 156ms TTFA on 4090)" ;;
        TTS_PROVIDER:azure)      echo "Azure AI Speech neural voices, cloud (your own key and region; billed)" ;;
        TTS_PROVIDER:auto)       echo "Automatic fallback chain" ;;
        # Not offered above. Only ever rendered for an existing .env that still
        # says elevenlabs, which the picker carries over instead of silently
        # rewriting. The description is the warning that it must be changed.
        TTS_PROVIDER:elevenlabs) echo "NOT IMPLEMENTED - tts-service refuses to start on this value" ;;

        # Whisper models
        WHISPER_MODEL:tiny.en)   echo "Fastest, English only (~75MB)" ;;
        WHISPER_MODEL:base.en)   echo "Fast, English only (~150MB)" ;;
        WHISPER_MODEL:small.en)  echo "Balanced, English only (~500MB)" ;;
        WHISPER_MODEL:medium.en) echo "High quality, English only (~1.5GB)" ;;
        WHISPER_MODEL:tiny)      echo "Fastest, multilingual (~75MB)" ;;
        WHISPER_MODEL:base)      echo "Fast, multilingual (~150MB)" ;;
        WHISPER_MODEL:small)     echo "Balanced, multilingual (~500MB)" ;;
        WHISPER_MODEL:medium)    echo "High quality, multilingual (~1.5GB)" ;;
        WHISPER_MODEL:large-v3)  echo "Best accuracy, multilingual (~3GB)" ;;

        # Device
        WHISPER_DEVICE:cpu)  echo "CPU inference (slower but universal)" ;;
        WHISPER_DEVICE:cuda) echo "NVIDIA GPU inference (fast, requires GPU)" ;;

        # Compute type
        WHISPER_COMPUTE_TYPE:int8)    echo "8-bit quantized (fastest, lowest memory)" ;;
        WHISPER_COMPUTE_TYPE:float16) echo "16-bit float (balanced, GPU recommended)" ;;
        WHISPER_COMPUTE_TYPE:float32) echo "32-bit float (highest precision)" ;;

        # ONNX
        ONNX_PROVIDER:CPUExecutionProvider) echo "CPU only (universal)" ;;
        "ONNX_PROVIDER:CUDAExecutionProvider,CPUExecutionProvider") echo "GPU with CPU fallback" ;;

        *) echo "" ;;
    esac
}
