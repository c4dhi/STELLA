# STT Service Dockerfile
# Supports multiple providers:
# - Sherpa-ONNX: Lightweight streaming model (~180MB) - default
# - faster-whisper: GPU-accelerated model (~3GB for large-v3) - requires ENABLE_GPU=true
# - Azure AI Speech: cloud recognition, no model weights - requires STT_PROVIDER=azure
#
# Build args:
#   ENABLE_GPU=true - Use NVIDIA CUDA base image with GPU dependencies. On ARM:
#                     Whisper on PyTorch instead (requirements-gpu-arm64.txt)
#   ENABLE_GPU=false (default) - Use python:slim for CPU-only builds
#   STT_PROVIDER=azure - Also install the Azure Speech SDK (proprietary, see
#                        NOTICE.md). Any other value leaves the image as it was.
#
# TARGETARCH, the processor the image is built for, comes from BuildKit (or
# from the deploy scripts when they use the legacy builder).

ARG ENABLE_GPU=false
# Set by BuildKit; the deploy scripts pass it to the legacy builder.
ARG TARGETARCH

# ============================================================================
# CPU-only base image
# ============================================================================
FROM python:3.14-slim AS base-cpu

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    wget \
    curl \
    ca-certificates \
    libgomp1 \
    git \
    && rm -rf /var/lib/apt/lists/*

# ============================================================================
# GPU base image
# ============================================================================
# PINNED, AND NOT SAFELY BUMPABLE. The CUDA version here must be supported by
# the GPU node's *driver*. torch is pinned to a CPU-only build (see
# requirements-gpu.txt, #1118) and bundles no CUDA runtime of its own, so
# this base version is driven by onnxruntime-gpu and ctranslate2 instead.
#
# onnxruntime-gpu has the same trap torch had: unpinned, it follows PyPI to
# whatever's latest, and from 1.27.0 that links against CUDA 13 libraries
# (libcudart.so.13 etc.) this CUDA 12.4.1 base doesn't have. Pinned to 1.26.0,
# the last release built against CUDA 12 / cuDNN 9 -- confirmed by checking
# libonnxruntime_providers_cuda.so's own NEEDED entries (#1118).
#
# Dependabot bumped this to 13.3.1 on 2026-07-30. When it was first rebuilt on
# 2026-08-25 every pod failed in the NVIDIA prestart hook before the container
# process even started:
#
#   nvidia-container-cli: requirement error: unsatisfied condition: cuda>=13.3
#
# Measured 2026-09-01: production (L4) runs driver 565.57.01 -> max CUDA 12.7;
# test (T4) runs 580.173.02 -> max CUDA 13.0. 13.3.1 is unrunnable on BOTH.
# Bump this only together with the node drivers, and only after actually
# starting the image on a GPU host. See .github/dependabot.yml.
FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04 AS base-gpu

WORKDIR /app

# Prevent interactive prompts during package installation
ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=UTC

# Install Python 3.11 and system dependencies
# jammy's own python3.11 package is 3.11.0~rc1, a release candidate we must
# never ship, and the deadsnakes PPA that used to supply a real 3.11 answered
# 503 on about half its .deb downloads and failed the production release
# three times in a row (23 Nov). Built from python.org's own source tarball
# instead — no third-party apt repository or signing key involved, and
# python.org's hash is checked before anything is extracted.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    tzdata \
    zlib1g-dev \
    libssl-dev \
    libbz2-dev \
    libreadline-dev \
    libsqlite3-dev \
    libffi-dev \
    liblzma-dev \
    wget \
    curl \
    ca-certificates \
    libgomp1 \
    git \
    && cd /tmp \
    && wget -q https://www.python.org/ftp/python/3.11.18/Python-3.11.18.tgz \
    && echo "5f62711b12470fd435f83f1451c1b1ef4a179aebc715c716874b0967567d814e  Python-3.11.18.tgz" | sha256sum -c - \
    && tar -xzf Python-3.11.18.tgz \
    && cd Python-3.11.18 \
    && ./configure --prefix=/usr/local \
    && make -j"$(nproc)" \
    && make altinstall \
    && cd / && rm -rf /tmp/Python-3.11.18* \
    && ln -sf /usr/local/bin/python3.11 /usr/bin/python3.11 \
    && ln -sf /usr/local/bin/python3.11 /usr/bin/python3 \
    && ln -sf /usr/local/bin/python3.11 /usr/bin/python \
    && ln -sf /usr/local/bin/pip3.11 /usr/bin/pip3.11 \
    && ln -sf /usr/local/bin/pip3.11 /usr/bin/pip3 \
    && ln -sf /usr/local/bin/pip3.11 /usr/bin/pip \
    && python3 -m pip install --upgrade pip \
    && python3 --version \
    && python3 -c "import ssl, ctypes, bz2, lzma, sqlite3; print('[STT] stdlib ssl/ctypes/bz2/lzma/sqlite3 present')" \
    && rm -rf /var/lib/apt/lists/*

# CUDA environment (set by NVIDIA base image, but ensure they're available)
ENV CUDA_HOME=/usr/local/cuda
ENV LD_LIBRARY_PATH=/usr/local/cuda/lib64:${LD_LIBRARY_PATH}
ENV PATH=/usr/local/cuda/bin:${PATH}

# ============================================================================
# GPU base image on ARM: PyTorch's wheels bring CUDA with them (#1203)
# ============================================================================
FROM python:3.11-slim AS base-gpu-arm64

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    wget \
    curl \
    ca-certificates \
    libgomp1 \
    git \
    && rm -rf /var/lib/apt/lists/*

# What the nvidia/cuda image sets: the NVIDIA runtime injects the GPU only then.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=compute,utility

# ============================================================================
# Final image - select base based on ENABLE_GPU and the processor
# ============================================================================
ARG ENABLE_GPU
FROM base-cpu AS final-false-amd64
FROM base-cpu AS final-false-arm64
FROM base-gpu AS final-true-amd64
FROM base-gpu-arm64 AS final-true-arm64
FROM final-${ENABLE_GPU}-${TARGETARCH} AS final

WORKDIR /app

# ============================================================================
# Base requirements (always installed - for Sherpa-ONNX)
# ============================================================================
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ============================================================================
# GPU requirements (only when ENABLE_GPU=true - for faster-whisper)
# ============================================================================
ARG ENABLE_GPU
COPY requirements-gpu.txt requirements-gpu-arm64.txt ./
RUN if [ "$ENABLE_GPU" = "true" ] && [ "$(dpkg --print-architecture)" = "arm64" ]; then \
        echo "[STT] Installing GPU dependencies for ARM (openai-whisper, torch)..." && \
        pip install --no-cache-dir -r requirements-gpu-arm64.txt && \
        python3 -c "import torch, whisper, onnxruntime; assert torch.version.cuda, 'torch has no CUDA'; print('[STT] torch/whisper/onnxruntime import OK')"; \
    elif [ "$ENABLE_GPU" = "true" ]; then \
        echo "[STT] Installing GPU dependencies (faster-whisper, torch, ctranslate2, onnxruntime-gpu)..." && \
        pip install --no-cache-dir -r requirements-gpu.txt && \
        python3 -c "import ctranslate2, faster_whisper, onnxruntime; print('[STT] ctranslate2/faster_whisper/onnxruntime import OK')" && \
        echo "[STT] GPU dependencies installed successfully"; \
    else \
        echo "[STT] Installing onnxruntime (CPU)..." && \
        pip install --no-cache-dir onnxruntime>=1.16.0; \
    fi

# ============================================================================
# Azure AI Speech (only when STT_PROVIDER=azure)
# ============================================================================
# The Speech SDK is proprietary (see NOTICE.md), so only an image that was
# built for Azure carries it. Without it, STT_PROVIDER=azure refuses to start.
ARG STT_PROVIDER=sherpa
COPY requirements-azure.txt .
RUN if [ "$STT_PROVIDER" = "azure" ]; then \
        echo "[STT] Installing the Azure Speech SDK..." && \
        pip install --no-cache-dir -r requirements-azure.txt; \
    fi

# ============================================================================
# Proto sources (compiled AFTER the app code is copied — see below)
# ============================================================================
COPY proto/ ./proto/

# ============================================================================
# Model download scripts (models are downloaded at runtime via init container)
# ============================================================================
# Models are stored on PersistentVolume, not in the image.
# This keeps the image slim (~500MB instead of ~4GB for GPU builds).
# The init container runs these scripts to populate the PV on first startup.
COPY download_sherpa_model.py download_whisper_model.py download_silero_vad.py ./

# Environment defaults for cache directories (mounted from PV at runtime)
ENV WHISPER_MODEL=large-v3
ENV WHISPER_CACHE_DIR=/root/.cache/whisper
ENV SILERO_VAD_CACHE_DIR=/root/.cache/silero-vad

# ============================================================================
# Application code
# ============================================================================
COPY src/ ./src/

# ============================================================================
# Proto compilation — INTO src/, and AFTER copying it
# ============================================================================
# Both parts of that matter.
#
# CMD runs `python src/stt_server.py`, which puts /app/src at the head of
# sys.path — so `import stt_pb2` resolves to src/stt_pb2.py, never to /app.
# This step used to emit into /app, where nothing could import it, while the
# service quietly ran on the stubs committed under src/. Adding a proto field
# then built and shipped an image that did not have it, and the mismatch only
# showed up at runtime as:
#
#   ValueError: Protocol message TranscriptEvent has no "decode_diagnostics" field
#
# Generating into src/ after the COPY means the build output always wins over
# whatever is committed, so the two cannot drift again. The committed stubs
# stay in git for local runs and tests, which have no build step.
RUN python -m grpc_tools.protoc \
    -I./proto \
    --python_out=./src \
    --grpc_python_out=./src \
    proto/stt.proto \
 && python -c "import sys; sys.path.insert(0, './src'); import stt_pb2; \
    assert hasattr(stt_pb2.TranscriptEvent(), 'decode_diagnostics'); \
    print('[STT] proto stubs regenerated and importable')"

# ============================================================================
# Environment defaults
# ============================================================================
ENV PYTHONUNBUFFERED=1
ENV GRPC_PORT=50051

# STT Provider selection. The default follows the build arg, so an image
# built for a provider runs it. An unknown value is fatal at startup.
# - 'sherpa' (default): Lightweight CPU model
# - 'whisper': GPU-accelerated model (requires ENABLE_GPU=true build)
# - 'azure': Azure AI Speech (requires STT_PROVIDER=azure build, and
#   AZURE_SPEECH_KEY / AZURE_SPEECH_REGION at runtime)
ENV STT_PROVIDER=${STT_PROVIDER}

# Sherpa-ONNX configuration
ENV SHERPA_ONNX_CACHE_DIR=/root/.cache/sherpa-onnx
ENV ONNX_PROVIDER=CPUExecutionProvider

# faster-whisper configuration (only used when STT_PROVIDER=whisper)
ENV WHISPER_CACHE_DIR=/root/.cache/whisper
ENV WHISPER_DEVICE=cpu
ENV WHISPER_COMPUTE_TYPE=int8
ENV WHISPER_BEAM_SIZE=5
ENV WHISPER_LANGUAGE=

# Silero VAD configuration (for whisper provider)
ENV SILERO_VAD_CACHE_DIR=/root/.cache/silero-vad

# ============================================================================
# Whisper VAD configuration (Silero VAD - 3-state machine)
# Industry-standard approach based on LiveKit, OpenAI Realtime, Deepgram
# ============================================================================
# Single VAD signal (probability threshold) - higher = stricter, less noise false positives
# 0.6+ recommended to avoid picking up TTS echo from speakers
ENV VAD_THRESHOLD=0.6
# RMS energy gate - filters quiet background noise before VAD processing
# 0.015 = ~-36dB, rejects ambient noise while accepting normal speech
# Increase to 0.02-0.03 for noisier environments
ENV VAD_RMS_THRESHOLD=0.015
# Silence duration to trigger MAYBE_ENDING state
ENV VAD_SILENCE_DURATION_MS=500
# Continuation window: additional wait in MAYBE_ENDING before final
# Handles natural pauses (thinking, hesitation) without fragmenting utterances
ENV VAD_CONTINUATION_WINDOW_MS=600
# Maximum total silence before forced endpoint (prevents infinite waiting)
ENV VAD_MAX_ENDPOINTING_DELAY_MS=2000
# Minimum speech duration to accept (filters short noise bursts)
ENV VAD_MIN_SPEECH_MS=400
# Safety timeout
ENV VAD_MAX_SPEECH_DURATION_MS=30000
# Partial transcript interval
ENV PARTIAL_INTERVAL_MS=1000
# Audio inactivity timeout (forces endpoint when no audio received)
ENV VAD_AUDIO_INACTIVITY_TIMEOUT_MS=1500
# Effective pause tolerance: silence_duration + continuation_window = 1100ms

# ============================================================================
# Sherpa VAD configuration (RMS-based - energy detection)
# ============================================================================
ENV SHERPA_SILENCE_THRESHOLD=1.5
ENV SHERPA_SPEECH_TIMEOUT=10.0
# 0.001 (-60dB), i.e. wide open. Tried 0.008 to stop room noise ducking the
# agent; it cost transcription accuracy, because on this provider the same gate
# also decides what counts as silence for endpointing. False barge-ins are
# handled by the duck watchdog in the SDK instead. Note this ENV overrides the
# Python default, so this line is the one that actually takes effect.
ENV SHERPA_RMS_THRESHOLD=0.001
# Silence before speech_ended fires (the agent stops ducking). The remaining
# wait before the transcript is finalised is derived from
# SHERPA_SILENCE_THRESHOLD, so endpointing timing is unchanged — this only
# splits "they stopped" from "they are done", which used to be one event.
ENV SHERPA_SILENCE_DURATION_MS=500
ENV SHERPA_PRE_BUFFER_SAMPLES=8000
ENV SHERPA_MIN_TRANSCRIPT_CHARS=3

# Expose gRPC port
EXPOSE 50051

# Run the server
CMD ["python", "-u", "src/stt_server.py"]
