---
sidebar_position: 5
title: Environment Variables
description: Complete reference for all STELLA environment variables
---

# Environment Variables

Complete reference for all environment variables used in the STELLA platform. Variables are organized by category and include default values, requirements, and detailed descriptions.

## Quick Reference

Jump to a specific category:

| Category | Description |
|----------|-------------|
| [Core Server](#core-server) | Node environment, ports |
| [Database](#database) | PostgreSQL configuration |
| [Security](#security) | JWT, encryption keys |
| [LiveKit](#livekit) | WebRTC server configuration |
| [AI APIs](#ai-apis) | OpenAI and other AI services |
| [Speech-to-Text](#speech-to-text) | STT provider configuration |
| [Text-to-Speech](#text-to-speech) | TTS provider configuration |
| [GPU Acceleration](#gpu-acceleration) | GPU/CUDA settings |
| [Kubernetes](#kubernetes) | K8s namespace, DNS configuration |
| [Agent Configuration](#agent-configuration) | Agent images and directories |
| [Agent SDK (Pod-Level)](#agent-sdk-pod-level) | TTS, turn management, debouncing inside agent pods |
| [Public URLs](#public-urls) | Frontend URLs and API endpoints |
| [Storage](#storage) | Temporary directories and paths |

---

## Core Server

Basic server configuration for the STELLA backend.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `NODE_ENV` | No | `local` | Environment mode. Use `local` for development with localhost URLs, `production` for deployment with custom domains |
| `PORT` | No | `3000` | HTTP server port for the backend API |
| `GRPC_PORT` | No | `50051` | gRPC server port for internal service communication |
| `PRODUCTION_DOMAIN` | No | - | Your domain for production deployment (e.g., `yourdomain.com`). Only used when `NODE_ENV=production` |
| `SHARED_HOST` | No | `false` | Set to `true` when other software uses Docker or the GPU on the same machine. See [Sharing the machine](../deployment/production.md#sharing-the-machine-with-other-software) |

---

## Database

PostgreSQL database connection settings.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | **Yes** | - | PostgreSQL connection string. Format: `postgresql://user:password@host:port/database?schema=public` |
| `POSTGRES_DB` | No | `session_management` | Database name |
| `POSTGRES_USER` | No | `postgres` | Database username |
| `POSTGRES_PASSWORD` | **Yes** | - | Database password. Use a strong, unique password in production |

**Example Configuration:**

```bash
POSTGRES_DB=session_management
POSTGRES_USER=postgres
POSTGRES_PASSWORD=your-secure-db-password
DATABASE_URL="postgresql://postgres:your-secure-db-password@localhost:5432/session_management?schema=public"
```

---

## Security

Authentication and encryption settings.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `JWT_SECRET` | **Yes** | - | Secret key for signing JWT tokens. Use 64+ characters in production |
| `ENV_VAR_ENCRYPTION_KEY` | **Yes** (prod) | - | AES-256 encryption key for sensitive environment variables stored in database. Generate with: `openssl rand -hex 32` |
| `INTERNAL_API_KEY` | No | kept in the cluster, or generated | Key the message recorder sends in `X-Internal-Key` to the backend's internal monitoring endpoints (`/internal/monitoring/logs` and `/status`). Without it they answer 401. Under Kubernetes leave it unset: the deploy creates it once in its own secret, `stella-internal-key`, keeps it across redeploys and gives it to both the backend and the recorder. Set it only to run them outside Kubernetes |

:::caution Encryption Key Security
The `ENV_VAR_ENCRYPTION_KEY` must be exactly 64 hex characters (32 bytes). **Losing this key means losing access to all encrypted environment variables!** Store it securely in a secrets manager.
:::

---

## LiveKit

WebRTC server configuration for real-time audio/video communication.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `LIVEKIT_URL` | **Yes** | `ws://localhost:7880` | Internal LiveKit URL for services running in K8s pods |
| `PUBLIC_LIVEKIT_URL` | **Yes** | `ws://localhost:7880` | Public LiveKit URL for browser clients |
| `LIVEKIT_API_KEY` | **Yes** | `devkey` | LiveKit API key for authentication |
| `LIVEKIT_API_SECRET` | **Yes** | `secret` | LiveKit API secret |
| `LIVEKIT_TURN_ENABLED` | No | `false` | Enable TURN server for NAT traversal in production |
| `LIVEKIT_TURN_DOMAIN` | No | - | Domain for TURN server (e.g., `turn.yourdomain.com`) |

Since 2.0.0, an uploaded agent's pod gets neither `LIVEKIT_API_KEY` nor `LIVEKIT_API_SECRET`. STELLA sets `LIVEKIT_TOKEN` instead, a token for that session's room and the agent's identity only. Built-in agents still get the key and secret.

**URL Configuration:**

- **Local development**: Both URLs typically point to `ws://localhost:7880`
- **Production**: `LIVEKIT_URL` uses internal addressing (e.g., `ws://host.minikube.internal:7880`), while `PUBLIC_LIVEKIT_URL` uses your public domain with TLS (e.g., `wss://livekit.yourdomain.com`)

---

## AI APIs

API keys for AI services used by agents.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `LLM_PROVIDER` | No | `openai` | `openai`, or `custom` for your own server (see [Custom LLM](#custom-llm)) |
| `OPENAI_API_KEY` | With `openai` | - | OpenAI API key. Format: `sk-proj-xxxxx` |
| `OPENAI_PLAN_GENERATOR_API_KEY` | No | - | Separate OpenAI key for plan generation (cost isolation). Not used with `LLM_PROVIDER=custom` |
| `CUSTOM_LLM_BASE_URL`, `CUSTOM_LLM_MODEL` | With `custom` | - | The server's address and the model's name on it |
| `CUSTOM_LLM_API_KEY`, `CUSTOM_LLM_REASONING_EFFORT`, `CUSTOM_LLM_EXTRA_TOKENS` | No | - | See [Custom LLM](#custom-llm) |

### Custom LLM

STELLA and its built-in agents can use any server that speaks the OpenAI chat completions API instead of OpenAI: LiteLLM, vLLM, Ollama (`/v1`) and others. You need either an OpenAI key or a custom server:

| Variable | Needed | Description |
|----------|--------|-------------|
| `LLM_PROVIDER` | No | `openai` (default) or `custom` |
| `OPENAI_API_KEY` | With `openai` | OpenAI API key. Never sent to a custom server |
| `CUSTOM_LLM_BASE_URL` | With `custom` | Address of the server, usually ending in `/v1`, such as `https://llm.example.org/v1` |
| `CUSTOM_LLM_MODEL` | With `custom` | Model name on that server |
| `CUSTOM_LLM_API_KEY` | No | Key for the server. Leave it empty when it needs none |
| `CUSTOM_LLM_REASONING_EFFORT` | No | For a model that thinks before it answers: `none`, `minimal`, `low`, `medium` or `high`. Less is faster. Empty sends nothing |
| `CUSTOM_LLM_EXTRA_TOKENS` | No | Tokens added to the limit of every call (default `0`) |

The same names are set in two places, and one does not fill in the other:

- **For an agent**, in its deployment or an environment variable template: Settings → Environment Variables, or the **Keys** tab when you deploy. Set "Language model" to "Custom server". This covers every call the agent makes.
- **For the server's own AI features** (generating a plan from a description), in `.env.local` or `.env.production`, or through the setup wizard. An agent never receives these, so the operator's key stays on the server.

Things to know:

- **One model answers every call.** `CUSTOM_LLM_MODEL` replaces the model names in the Configurator, in experts and in the agent's code, which are OpenAI's and unknown to your server.
- **The model has to support tool calls and JSON output.** STELLA records answers and moves through a plan with tool calls. With vLLM, start the server with `--enable-auto-tool-choice` and the `--tool-call-parser` for your model.
- **A model that thinks needs room.** STELLA gives short answers short limits, down to a few tokens. A reasoning model can spend that on its thoughts and return nothing; the agent log then says so. Set `CUSTOM_LLM_REASONING_EFFORT` to `none` or `low`, and a few hundred `CUSTOM_LLM_EXTRA_TOKENS`.
- **The address has to be reachable from the agent's pod.** `localhost` there is the pod itself.
- STELLA's prompts are tuned on OpenAI models. Try a conversation before you use another model in a study.

An agent with `LLM_PROVIDER=custom` and no address or model is refused at deploy. Outside STELLA it stops at startup and names what is missing. Agents you build get the same behaviour by calling models through the SDK's `LLMService`; declare the variables in your `agent.yaml` as the built-in agents do. This needs an Agent SDK newer than 0.12.1: an older one ignores `LLM_PROVIDER` and keeps calling OpenAI, so set `sdk.minVersion` to the version you build with.

---

## Speech-to-Text

Configure the speech recognition provider and settings.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `STT_PROVIDER` | No | `sherpa` | STT provider: `sherpa` (lightweight CPU), `whisper` (GPU-accelerated, best accuracy) or `azure` (Azure AI Speech, cloud). Any other value stops the service at startup |

<details>
<summary><strong>Whisper Configuration</strong></summary>

These settings only apply when `STT_PROVIDER=whisper`:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WHISPER_MODEL` | No | `large-v3` | Model size. Options: `tiny.en`, `base.en`, `small.en`, `medium.en` (English-only) or `tiny`, `base`, `small`, `medium`, `turbo`, `large-v3` (multilingual). `turbo` is about four times faster than `large-v3` |
| `WHISPER_DEVICE` | No | `cpu` | Compute device: `cpu` or `cuda` |
| `WHISPER_COMPUTE_TYPE` | No | `int8` | Quantization type: `float16`, `int8`, `int8_float16` |
| `WHISPER_BEAM_SIZE` | No | `5` | Beam search width. Higher = more accurate but slower |
| `WHISPER_LANGUAGE` | No | (auto-detect) | Force specific language code (e.g., `en`, `de`, `fr`) for the whole STT service. Empty for auto-detection. To fix a *single* agent's language, set `STELLA_LANGUAGE` on that agent instead — it pins transcription per session without affecting other agents |

</details>

<details>
<summary><strong>Azure AI Speech Configuration</strong></summary>

These settings only apply when `STT_PROVIDER=azure`. See [Azure AI Speech](../deployment/azure-speech) for what they do and for the image build.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `AZURE_SPEECH_KEY` | **Yes** | - | Key of your own Azure AI Speech resource. Shared with `TTS_PROVIDER=azure` |
| `AZURE_SPEECH_REGION` | **Yes** | - | Azure region of that resource, e.g. `westeurope`. Shared with `TTS_PROVIDER=azure` |
| `AZURE_SPEECH_LOCALE_MAP` | No | `de=de-DE,en=en-US,fr=fr-FR,it=it-IT` | Recognition locale per language an agent declares for its session |
| `AZURE_STT_LOCALE` | **Yes** | (none; the wizard suggests `de-CH`) | The one locale for sessions that declare no language ("Auto" in the deploy dialog). Azure cannot detect the language, so the deployment is refused without it |
| `AZURE_STT_FLUSH_BUDGET_MS` | No | `300` | How long the end of a turn waits for Azure's final transcript (ms) |
| `AZURE_STT_CONFIDENCE_FLOOR` | No | `0.30` | A final transcript below this, of which nothing was shown yet, is dropped as noise |
| `AZURE_STT_PROFANITY` | No | `raw` | `raw`, `masked` or `removed` |

</details>

<details>
<summary><strong>VAD (Voice Activity Detection) Configuration</strong></summary>

Silero VAD settings for the whisper provider:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `VAD_THRESHOLD` | No | `0.5` | Voice detection threshold (0.0-1.0). Higher = less sensitive |
| `VAD_MIN_SILENCE_MS` | No | `500` | Minimum silence duration (ms) before considering speech ended |
| `PARTIAL_INTERVAL_MS` | No | `1000` | Interval for partial transcription updates |

</details>

<details>
<summary><strong>Interruption Threshold & Diagnostics</strong></summary>

The STT service reads these from the platform configuration. It decides when the user's speech is long enough to count as an interruption, and it reports that to the agent. Whether an agent acts on it is set per deployment: see `BARGE_IN_ENABLED` under [Agent SDK (Pod-Level)](#agent-sdk-pod-level).

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BARGE_IN_MIN_SPEECH_MS` | No | `600` | Voiced audio (ms) before the user's speech counts as an interruption instead of a backchannel like "mhm". Below it the agent keeps talking; above it the agent stops and listens. Lower yields sooner but lets "mhm" cut it off |
| `STELLA_MODEL_KEEP_WARM` | No | `true` | Keeps the speech-recognition and voice models warm in the background so the first sentence after an idle spell is not slow. Set to `false` to turn it off. Asked in the setup wizard. Providers that are not kept warm (Azure) are never warmed, whatever this says |
| `STT_DECODE_DIAGNOSTICS` | No | `0` | `1` logs per-turn decode metrics and fills the STT cards in the session metrics modal. Costs extra GPU work per turn, so leave it at `0` in normal use |

</details>

---

## Text-to-Speech

Configure the speech synthesis provider and settings.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TTS_PROVIDER` | No | `piper` | TTS provider: `piper` (fast local CPU), `kokoro` (fast local GPU), `chatterbox` (multilingual), `azure` (Azure AI Speech, cloud), `elevenlabs` (best quality), or `auto` (fallback chain) |

**Provider Comparison:**

| Provider | Latency | Quality | Cost | Notes |
|----------|---------|---------|------|-------|
| `piper` | 30-80ms | Good | Free | CPU-only, lowest latency |
| `kokoro` | 50-100ms | Good | Free | GPU-accelerated |
| `chatterbox` | 100-200ms | Good | Free | Multilingual |
| `azure` | 100-200ms | Excellent | Paid | Cloud, neural voices in many languages, no GPU |
| `elevenlabs` | 200-300ms | Excellent | Paid | Best voice quality |
| `auto` | Varies | Varies | Mixed | Fallback: piper → chatterbox → kokoro |

<details>
<summary><strong>ElevenLabs Configuration</strong></summary>

These settings only apply when `TTS_PROVIDER=elevenlabs`:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ELEVENLABS_API_KEY` | **Yes** | - | ElevenLabs API key |
| `ELEVENLABS_VOICE_ID` | No | `Xb7hH8MSUJpSbSDYk0k2` | Voice ID from ElevenLabs |
| `ELEVENLABS_MODEL_ID` | No | `eleven_turbo_v2_5` | Model ID. `eleven_turbo_v2_5` offers best latency |

</details>

<details>
<summary><strong>Azure AI Speech Configuration</strong></summary>

These settings only apply when `TTS_PROVIDER=azure`. See [Azure AI Speech](../deployment/azure-speech) for what they do and for the image build.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `AZURE_SPEECH_KEY` | **Yes** | - | Key of your own Azure AI Speech resource. Shared with `STT_PROVIDER=azure` |
| `AZURE_SPEECH_REGION` | **Yes** | - | Azure region of that resource, e.g. `westeurope`. Shared with `STT_PROVIDER=azure` |
| `AZURE_TTS_LANGUAGE` | No | `en` | Language of a sentence that names none. Needs a voice in the default map |
| `AZURE_TTS_VOICE_GENDER` | No | `female` | `female` or `male`: which voice map is the default |
| `AZURE_TTS_VOICE_FEMALE` | No | `de=de-DE-SeraphinaMultilingualNeural,en=en-US-JennyNeural,fr=fr-FR-DeniseNeural,it=it-IT-ElsaNeural` | Female voice per language |
| `AZURE_TTS_VOICE_MALE` | No | `de=de-DE-ConradNeural,en=en-US-GuyNeural,fr=fr-FR-HenriNeural,it=it-IT-DiegoNeural` | Male voice per language |
| `AZURE_TTS_MAX_CONCURRENCY` | No | `4` | Sentences that may be synthesised at once |

</details>

<details>
<summary><strong>Kokoro Configuration</strong></summary>

Kokoro is automatically configured based on GPU settings. When `ENABLE_GPU=true`, Kokoro uses CUDA acceleration for best performance.

</details>

---

## GPU Acceleration

Configure GPU support for STT and TTS services.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ENABLE_GPU` | No | `false` | Enable GPU support. Set to `true` for CUDA-accelerated inference |
| `SPEECH_GPU_UUID` | No | (all GPUs) | Run speech recognition and voice on this GPU only. Use the ID from `nvidia-smi -L` (`GPU-…`), not the number, which can change. A deploy stops if the machine has no such GPU |
| `ONNX_PROVIDER` | No | `CUDAExecutionProvider,CPUExecutionProvider` | ONNX Runtime execution providers for STT/TTS |

**Requirements for GPU mode:**
- Linux with NVIDIA GPU (Tesla T4, RTX 3000+, etc.)
- NVIDIA drivers installed (`nvidia-smi` should work)
- K3s with NVIDIA Container Toolkit

**ARM processors** (`aarch64`, for example NVIDIA Grace): the same settings work, with different builds inside the images.

| | Intel/AMD | ARM |
|---|---|---|
| Whisper | faster-whisper (CUDA 12.4) | openai-whisper on PyTorch (CUDA 12.8), same model names |
| Qwen3, Chatterbox | PyTorch, CUDA 12.4 and 12.1 | PyTorch, CUDA 12.8 |
| Kokoro | GPU | processor only |
| Driver | CUDA 12.4 or newer | CUDA 12.8 or newer |

:::note macOS
macOS automatically falls back to CPU mode as NVIDIA GPUs are not supported.
:::

---

## Kubernetes

Kubernetes cluster and DNS configuration.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `KUBERNETES_NAMESPACE` | No | `ai-agents` | Namespace for agent pods |
| `CUSTOM_DNS_SERVERS` | No | - | Custom DNS servers for CoreDNS (space-separated). Example: `"8.8.8.8 8.8.4.4"` |
| `AUTO_DETECT_K8S_DNS` | No | `false` | Auto-detect CoreDNS IP in production |
| `KUBERNETES_DNS_NAMESERVER` | No | `10.96.0.10` | Fallback DNS IP for pod DNS resolution |
| `STELLA_ALERT_WEBHOOK_URL` | No | - | Production only. Where the health check posts when the site stops answering and when it answers again, as `{"text": "…"}` (Slack, Mattermost, Teams, Google Chat incoming webhooks). Unset, the alert is only in the journal. See [Production deployment](../deployment/production.md#83-deploy) |

**DNS Configuration:**

Custom DNS is useful for bypassing network DNS interception (e.g., corporate SSL inspection):

```bash
# Google DNS (recommended for production)
CUSTOM_DNS_SERVERS="8.8.8.8 8.8.4.4"

# Cloudflare DNS
CUSTOM_DNS_SERVERS="1.1.1.1 1.0.0.1"

# Use system default (local development)
CUSTOM_DNS_SERVERS=""
```

---

## Agent Configuration

Settings for agent deployment and management.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `AGENT_IMAGE` | No | `conversational-ai-server:latest` | Docker image for agent pods |
| `AGENTS_DIR` | No | `./agents` | Directory containing agent definitions |
| `DEFAULT_AGENT_TYPE` | No | `stella-v2-agent` | The agent type a deployment gets when it names none: deploy, restart, wake, public projects (`src/agents/default-agent-type.ts`) |
| `AGENT_RECONCILER_MODE` | No | `log` | Every 10 minutes the backend compares agent pods with agent rows. It removes a pod whose agent is gone or stopped for over 5 minutes, and marks a RUNNING agent STOPPED once two sweeps in a row (about 10 minutes apart) have found its pod missing. It never touches a RUNNING or STARTING agent's pod. `log` only logs what it would do, `delete` does it, `off` skips it (`src/agents/orphaned-agent-pods.ts`) |

### Connectors

The backend is the MCP client for every connector (see [Connectors](../agent-sdk/connectors.md)).

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `CONNECTORS_ALLOW_PRIVATE_HOSTS` | No | `false` | Allow connector URLs on localhost and private or cluster-internal addresses. For local development only |
| `CONNECTORS_CONNECT_TIMEOUT_MS` | No | `10000` | Time to connect to a connector's MCP server |
| `CONNECTORS_LIST_TIMEOUT_MS` | No | `15000` | Time to list its tools |
| `CONNECTORS_CALL_TIMEOUT_MS` | No | `60000` | Time for one tool call |

---

## Public URLs

URLs exposed to clients and frontend applications.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PUBLIC_API_URL` | No | `http://localhost:3000` | Public URL for the backend API |
| `VITE_API_URL` | No | `http://localhost:3000` | API URL for Vite frontend build |
| `VITE_LIVEKIT_URL` | No | `ws://localhost:7880` | LiveKit URL for Vite frontend build |

---

## Storage

File storage and temporary directory configuration.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `STELLA_AI_TEMP_DIR` | No | `/tmp` | Temporary directory for build artifacts, logs, and Docker image exports |

**Use Cases:**

- Docker build logs
- K3s image import/export (can be several GB)
- Temporary K8s manifests
- PID files for daemon mode

For production with limited root filesystem space:

```bash
STELLA_AI_TEMP_DIR=/mnt/stella-ai-temp
```

---

## Agent SDK (Pod-Level)

These environment variables are read by the STELLA Agent SDK inside each agent pod. They control audio pipeline behavior, turn management, and TTS. For how the audio pipeline actually works and why the timing constants are what they are, see [TTS & Audio Pipeline](./tts-pipeline.md). The SDK declares them itself (`stella_agent_sdk.platform_env`, exported as `contracts/sdk-platform-env.json`), so an agent's `agent.yaml` doesn't need to repeat them. An agent may still list one under `env.optional` to show it with its own description or default.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TTS_ENABLED` | No | `true` | Enable text-to-speech audio output. Set to `false` for text-only mode (skips TTS connection entirely) |
| `INTERRUPT_MODE` | No | `none` | Transcript interrupt behavior. `none` = strict turn-based gating (user speech suppressed while agent processes/narrates). `smart` = reserved for future barge-in with re-prompting |
| `BARGE_IN_ENABLED` | No | (agent decides) | Unset: barge-in is on for any agent that declares support for it. `true`/`false` forces it on or off for this deployment |
| `TRANSCRIPT_DEBOUNCE_MS` | No | `300` | Debounce window in milliseconds for aggregating rapid successive final transcripts. 300 ms is what the built-in agents declare and have run since 2.0.0. `0` turns it off: neither STT provider can emit a second final inside the window, so it only adds delay |
| `STELLA_AUDIO_QUEUE_MAX_FRAMES` | No | `3000` | Most incoming audio the agent holds for speech recognition, in 10 ms frames (`3000` is 30 s, about 3 MB). When full, the oldest audio is dropped and a warning is logged, so a stalled recognition stream cannot fill the pod's memory. Longer than any recognition reconnect, so a normal reconnect loses nothing |
| `STT_WARMUP_ENABLED` | No | `true` | Warm up the STT model on agent start and when participants join. Set to `false` to skip warmup |
| `STELLA_SPEECH_WAIT_SECONDS` | No | `720` | How long an agent waits for the STT and TTS services at start while they are still loading their models (their startupProbe's 10 min plus 2). The participant sees "Getting ready to listen…" meanwhile; after it, the agent stops. Text typed during the wait is kept and answered, in order, once the agent starts |
| `STELLA_TTS_PLAYBACK` | No | `auto` | Agent setting, per deployment; a deployment that leaves it at `auto` follows the platform default a system admin sets in Settings → Platform Defaults (from the next session). `auto` (and unset) starts each session in `stream` and switches once to `sentence` — never back — after 3 consecutive sentences synthesize slower than real time. `stream` always starts each sentence as it is generated; `sentence` always generates it whole first and then plays it, as 1.1.0 did. See [the TTS pipeline](./tts-pipeline.md) |
| `STELLA_TTS_PREROLL_MS` | No | auto | Jitter buffer (ms) held before each sentence plays. Unset, the agent picks it from the measured speed of the voice on this hardware (200 ms up to 3 s); setting a value pins it. Watch the agent log for "Pre-roll A -> B", "bridged" silence or "Playout starved". See [tuning guidance](./tts-pipeline.md#tuning-the-pre-roll-for-your-hardware) |
| `TTS_PROGRESS_TICK_MS` | No | `200` | How often a teleprompter progress envelope is emitted during playback |
| `TTS_VOICE` | No | provider default | Seed TTS voice, overridable per stream. Honored by voice-selecting providers, ignored by others |
| `TTS_LANGUAGE` | No | detected | Seed language for TTS (ISO 639-1). Empty = follow the per-turn detected language |
| `STELLA_TELEPROMPTER_ENABLED` | No | on | Stream the reply dimmed and light each word as it is spoken. Set `false` to disable |
| `SESSION_END_MODE` | No | `farewell` | What the agent does when the time cap or the organiser ends the session: `farewell`, `wrap_up` (calls `on_session_ending`) or `silent`. An agent may decide this itself by overriding `session_end_mode()`; see [Platform contract](../agent-sdk/platform-contract.md#when-the-session-ends) |
| `LIVEKIT_TOKEN` | Set by STELLA | – | Uploaded agents only: a token for this session's room and the agent's identity. When it is set, the SDK joins with it and needs neither `LIVEKIT_API_KEY` nor `LIVEKIT_API_SECRET` |
| `STELLA_CONNECTOR_TOKEN` | Set by STELLA | – | Pods with bound connectors only: a fresh random token per pod start that the SDK sends to call connectors. It stops working when the agent stops, is paused or its session closes. See [Connectors](../agent-sdk/connectors.md) |
| `STELLA_CLIENT_CHANNEL` | Set by STELLA | – | The `client` block of the agent's `agent.yaml` as JSON: the screen events and agent commands it declares, each with an optional schema for its data. STELLA sets it on every pod, as an empty declaration when there is no `client` block, which refuses every event and command. Left unset (outside STELLA) everything is allowed. See [Platform contract](../agent-sdk/platform-contract.md) |

The SDK also reads two timing settings that neither built-in agent declares in `agent.yaml`: `BARGE_IN_DUCK_TIMEOUT_MS` (default `1200`), after which a duck that was never confirmed as an interruption lifts by itself, so background noise cannot keep the agent quiet; and `STELLA_MUTE_SILENCE_MS` (default `3000`), the silence fed to speech recognition when a participant mutes the microphone, so the sentence in flight is finalized like any pause.

The SDK also reads `BARGE_IN_DUCK_GAIN` (default `0.25`): the volume the agent drops to the moment the user makes a sound, where `1.0` disables ducking. All three built-in agents declare it in `agent.yaml` ("Voice level while interrupted"), so it can be set from the deploy form.

### Who starts the conversation

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `STELLA_CONVERSATION_STARTS` | No | `participant` | Who opens the conversation in this deployment: `agent` or `participant`. Set it in the deployment's env var template or its own env vars, like any other; no `agent.yaml` has to declare it. Any other value is refused at deploy, restart and wake |

With `agent`, the participant's chat reads "The conversation will start in a moment. Please wait." and takes no typing until the agent's first message arrives, so nothing a participant types while the agent is still loading is lost. With `participant`, or when it is unset, the chat reads "No messages yet. Type a message below." and takes typing straight away.

STELLA only changes the participant's screen; what the agent does is up to its own code. Set `agent` for an agent that really opens the conversation, such as one that greets the participant from `wait_for_participant()`, or the input stays closed. The agent receives the variable in its pod and may read it to decide whether to open.

For a public project, the screen reads the value from the public agent's env var template and env vars before the agent has started, the same way the agent's start will.

For stella-v2 on public links, set `agent` only once the join greeting fires for participants already in the room. Today a plan's join greeting is spoken only to participants who join after the agent. On a public link the agent starts after the participant is already there, so it never greets, and with `agent` the participant waits behind a closed input ([#1164](https://github.com/c4dhi/STELLA/issues/1164)).

### Turn Management

When `TTS_ENABLED=true` (the default), the SDK enforces strict turn-based flow:

```
User speaks → Final transcript → Gate CLOSES → Agent processes → TTS narrates → Gate OPENS
```

While the gate is closed:
- **No partials** published to LiveKit (user speech invisible in frontend)
- **No finals** queued for the agent (prevents stale/fragmented input)
- **No barge-in** callbacks fired (when `INTERRUPT_MODE=none`)
- **STT stream stays alive** (no reconnection cost when gate re-opens)

A short utterance that begins and ends while the gate is closed, without passing `BARGE_IN_MIN_SPEECH_MS`, is not taken as a turn, even when it was a real answer like "okay" spoken while the agent was still waiting for its reply. It still appears in the transcript, marked "not counted as a turn", and the agent log has a `[GATE] Not taken as a turn` line for it.

In the v2 agent the gate stays closed from the bridge until the reply has been spoken, so a slow reply call keeps it closed longer. The reply call gets 4 s to its first streamed token, then one retry with 2 s (`[REPLY-TIMEOUT]` and `[REPLY-RETRY]` in the agent log, with the turn). If the retry stalls too, the agent says a short fallback line, the gate opens and it listens again. A reply that has started streaming is never cut off for being long.

When `TTS_ENABLED=false`, the gate still discards finals during processing but allows partials through to LiveKit (lighter turn management since processing completes quickly without narration).

### Manifest Declaration

An agent's own optional variables go under `env.optional` in `agent.yaml` (manifest 2.0), each with a type, so the deploy dialog and the template editor in Settings can show one control per setting, in tabs. STELLA sets `default` on the pod when the deployer leaves one empty; `agentDefault` is only shown:

```yaml
env:
  required:
    - OPENAI_API_KEY
  optional:
    - name: BARGE_IN_ENABLED
      type: boolean
      label: Barge-in
      description: "Let the participant interrupt the agent while it speaks."
      group: Conversation
      agentDefault: "true"
    - name: TTS_SPEED
      type: number
      label: Speaking speed
      group: Voice
      min: 0.5
      max: 2
      step: 0.05
      agentDefault: "1.0"
    - name: STELLA_LANGUAGE
      type: string
      format: language-or-auto
      default: auto
    - name: STELLA_TTS_PLAYBACK
      type: enum
      group: Voice
      advanced: true
      default: auto
      options:
        - { value: auto, label: Automatic }
        - { value: stream }
        - { value: sentence }
```

| Field | Meaning |
|-------|---------|
| `type` | `string` (the default), `secret`, `boolean`, `integer`, `number` or `enum` |
| `label`, `description` | What the form shows. Without a label the name is shown |
| `group` | The tab the setting goes in. Without one it goes under "General" |
| `advanced` | Put it in the last tab, "Advanced", whatever its group |
| `default` | Injected into the pod when nobody sets the variable |
| `agentDefault` | Shown as the default but never injected: the agent applies it itself. Use it where an explicit value changes behaviour, such as `BARGE_IN_ENABLED`, which locks the setting once set |
| `unsetLabel` | What the form says when there is no default, such as "Automatic" |
| `when` | The setting applies only while another optional setting has a value: `when: { name: LLM_PROVIDER, is: custom }`. Otherwise it is hidden, not checked, and its `default` is not set |
| `required` | Together with `when`: a deploy is refused without it while it applies. What every deploy needs belongs in `env.required` |
| `min`, `max`, `step`, `unit` | For `number` and `integer` only |
| `options` | For `enum` only, and required there |
| `format` | A fixed check a `string` value has to pass: `language` (a two-letter code such as `de`), `language-or-auto` (that, or `auto`) or `url` (an `http://` or `https://` address). An address is handled like a secret: the API never returns it and an MCP call cannot set it, because a stored key is sent to it. Manifests can't bring their own regular expression (ReDoS) |

The manifest validator refuses an enum without options, options or ranges on the wrong type, `min` above `max`, a default on a secret, both `default` and `agentDefault`, a `format` on anything but a string, and a default that does not fit its own type. Keys under `env.required` are required and shown as secrets.

Values are checked against the declaration when a template is saved and when an agent is deployed; a value that does not fit is refused with the key and the reason. Variables the agent does not declare are passed through unchecked, under the form's "Custom" tab.

Templates keep their values encrypted, and the declaration is applied when a template is read: the API returns the values of settings declared with a non-secret `type`, so the form can show them. It never returns a secret, an untyped setting (a package from before typed settings may declare a key that way) or a custom value. A template saved before typed settings is marked "Migrated · check" until its values are saved again (a rename alone does not clear it), and one holding a value that no longer fits is marked "Needs a fix".

---

## Agent Environment Variable Injection

STELLA provides a secure mechanism for injecting environment variables into agent pods. This allows users to configure API keys and secrets without exposing them in code.

### Flow Diagram

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Frontend UI   │    │  STELLA Backend  │    │  Kubernetes     │
│                 │    │                  │    │                 │
│  Create Env     │───▶│  Encrypt with    │───▶│  Store as       │
│  Template       │    │  AES-256-GCM     │    │  K8s Secret     │
└─────────────────┘    └──────────────────┘    └─────────────────┘
                                                       │
                                                       ▼
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Agent Pod     │◀───│  Mount Secret    │◀───│  Pod Creation   │
│                 │    │  as Env Vars     │    │                 │
│  Access via     │    │                  │    │  Session Start  │
│  os.environ     │    │                  │    │                 │
└─────────────────┘    └──────────────────┘    └─────────────────┘
```

### How It Works

1. **Template Creation**: Users create environment variable templates in the Frontend UI
2. **Encrypted Storage**: Variables are encrypted with AES-256-GCM using `ENV_VAR_ENCRYPTION_KEY`
3. **Pod Creation**: When a session starts, the backend creates a Kubernetes Secret
4. **Secret Mounting**: The secret is mounted into the agent pod as environment variables
5. **Agent Access**: Agents access variables via `os.environ` in Python

### Required Agent Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `OPENAI_API_KEY` | Unless `LLM_PROVIDER` is `custom` | OpenAI API key for conversation. See [Custom LLM](#custom-llm) for your own server |
| `ELEVENLABS_API_KEY` | No | ElevenLabs API key (if using ElevenLabs TTS) |

### SDK Usage

Agents using the STELLA SDK can access environment variables through the standard Python `os.environ`:

```python
import asyncio
import os

from stella_agent_sdk import BaseAgent, run_agent_from_env

# Access environment variables
openai_key = os.environ.get("OPENAI_API_KEY")
elevenlabs_key = os.environ.get("ELEVENLABS_API_KEY")


class MyAgent(BaseAgent):
    ...


# run_agent_from_env reads the platform's own variables (LiveKit, STT, TTS,
# session) and runs the agent until the session ends.
asyncio.run(run_agent_from_env(MyAgent()))
```

### Security Features

- **AES-256-GCM encryption**: All sensitive variables encrypted at rest
- **Per-session secrets**: Each session gets its own Kubernetes Secret
- **Automatic cleanup**: Secrets are deleted when the session ends
- **Namespace isolation**: Agent pods run in isolated namespace
- **No plaintext storage**: Variables never stored in plaintext in database

---

## Example Configurations

### Development Environment

Minimal configuration for local development:

```bash
# .env (Development)
NODE_ENV=local

# Database
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/stella?schema=public"

# LiveKit (local)
LIVEKIT_URL=ws://localhost:7880
PUBLIC_LIVEKIT_URL=ws://localhost:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret

# AI
OPENAI_API_KEY=sk-your-openai-key

# Security (can be simple for local dev)
JWT_SECRET=local-dev-secret-change-in-production
```

### Production Environment

Full configuration for production deployment:

```bash
# .env (Production)
NODE_ENV=production
PRODUCTION_DOMAIN=stella.yourdomain.com

# Database
POSTGRES_DB=stella
POSTGRES_USER=stella_user
POSTGRES_PASSWORD=<strong-password>
DATABASE_URL="postgresql://stella_user:<strong-password>@postgres:5432/stella?schema=public"

# Security
JWT_SECRET=<64+-character-secret>
ENV_VAR_ENCRYPTION_KEY=<output-of-openssl-rand-hex-32>

# LiveKit (production with TLS)
LIVEKIT_URL=ws://host.minikube.internal:7880
PUBLIC_LIVEKIT_URL=wss://livekit.stella.yourdomain.com
LIVEKIT_API_KEY=<your-livekit-key>
LIVEKIT_API_SECRET=<your-livekit-secret>
LIVEKIT_TURN_ENABLED=true
LIVEKIT_TURN_DOMAIN=turn.stella.yourdomain.com

# AI
OPENAI_API_KEY=sk-proj-xxxxx

# GPU (if available)
ENABLE_GPU=true
STT_PROVIDER=whisper
WHISPER_MODEL=large-v3
WHISPER_DEVICE=cuda
TTS_PROVIDER=kokoro

# Kubernetes
KUBERNETES_NAMESPACE=ai-agents
CUSTOM_DNS_SERVERS="8.8.8.8 8.8.4.4"

# Storage
STELLA_AI_TEMP_DIR=/mnt/stella-ai-temp
```

---

## Security Considerations

1. **Never commit `.env` files** - The `.env` file is gitignored by default
2. **Use strong secrets** - Generate cryptographic secrets with `openssl rand`
3. **Rotate keys periodically** - Especially `JWT_SECRET` and `ENV_VAR_ENCRYPTION_KEY`
4. **Use secrets managers** - In production, consider HashiCorp Vault or cloud-native solutions
5. **Limit API key scope** - Use API keys with minimal required permissions
6. **Separate keys per environment** - Use different API keys for development and production
