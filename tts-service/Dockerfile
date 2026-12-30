# TTS Service Dockerfile — single-provider image.
#
# The TTS_PROVIDER build arg selects exactly one provider's deps to
# install. Every other provider's `try: import …; except ImportError:`
# guard then sets `is_available=False`, so the running image only ever
# instantiates the one provider it was built for. This keeps the image
# small (each provider's deps are multi-GB on their own) and removes
# the "which torch wins" conflict between providers.
#
# Build args:
#   ENABLE_GPU=true       -> CUDA base image + CUDA-enabled wheels, for the
#                            processor the image is built for (Docker sets
#                            TARGETARCH)
#   TTS_PROVIDER=<name>   -> piper | kokoro | chatterbox | qwen3 | azure
#                            (also accepts `auto`, which installs the
#                             CPU-friendly fallback chain: piper + kokoro)
#
# Examples:
#   docker build --build-arg TTS_PROVIDER=qwen3   --build-arg ENABLE_GPU=true ...
#   docker build --build-arg TTS_PROVIDER=kokoro  --build-arg ENABLE_GPU=true ...
#   docker build --build-arg TTS_PROVIDER=piper   ...   # GPL-3.0 image
#   docker build --build-arg TTS_PROVIDER=azure   ...   # proprietary SDK, see NOTICE.md

ARG ENABLE_GPU=false
# Set by BuildKit; the deploy scripts pass it to the legacy builder.
ARG TARGETARCH
ARG TTS_PROVIDER=piper

# ============================================================================
# CPU-only base image
# ============================================================================
FROM python:3.14-slim AS base-cpu

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libsndfile1 \
    ffmpeg \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# ============================================================================
# GPU base image
# ============================================================================
# PINNED, AND NOT SAFELY BUMPABLE. The CUDA version here must be supported by
# the GPU node's *driver* and must match the torch wheel installed below
# (torch 2.5.1+cu124 for Qwen3). Dependabot bumped this to 13.3.1 on
# 2026-07-30. When it was first rebuilt on 2026-08-25 every pod failed in the
# NVIDIA prestart hook before the container process even started:
#
#   nvidia-container-cli: requirement error: unsatisfied condition: cuda>=13.3
#
# Measured 2026-09-01: production (L4) runs driver 565.57.01 -> max CUDA 12.7;
# test (T4) runs 580.173.02 -> max CUDA 13.0. 13.3.1 is unrunnable on BOTH.
# Bump this only together with the node drivers and the torch wheel, and only
# after actually starting the image on a GPU host. See .github/dependabot.yml.
FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04 AS base-gpu

WORKDIR /app

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=UTC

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
    libsndfile1 \
    ffmpeg \
    curl \
    ca-certificates \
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
    && python3 -c "import ssl, ctypes, bz2, lzma, sqlite3; print('[TTS] stdlib ssl/ctypes/bz2/lzma/sqlite3 present')" \
    && rm -rf /var/lib/apt/lists/*

ENV CUDA_HOME=/usr/local/cuda
ENV LD_LIBRARY_PATH=/usr/local/cuda/lib64:${LD_LIBRARY_PATH}
ENV PATH=/usr/local/cuda/bin:${PATH}

# ============================================================================
# GPU base image on ARM: PyTorch's wheels bring CUDA with them
# ============================================================================
# CUDA 12.8 is the first version PyTorch supports Blackwell GPUs with, and has
# ARM wheels; the 12.4 ones below do not exist for ARM (#1203).
FROM python:3.11-slim AS base-gpu-arm64

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libsndfile1 \
    ffmpeg \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# What the nvidia/cuda image sets: the NVIDIA runtime injects the GPU only then.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=compute,utility
ENV TORCH_PACKAGES="torch==2.11.0+cu128 torchaudio==2.11.0+cu128"
ENV TORCH_INDEX=https://download.pytorch.org/whl/cu128

# ============================================================================
# Final image — pick base by ENABLE_GPU and the processor
# ============================================================================
ARG ENABLE_GPU
FROM base-cpu AS final-false-amd64
FROM base-cpu AS final-false-arm64
FROM base-gpu AS final-true-amd64
FROM base-gpu-arm64 AS final-true-arm64
FROM final-${ENABLE_GPU}-${TARGETARCH} AS final

WORKDIR /app

ARG ENABLE_GPU
ARG TTS_PROVIDER

# ----------------------------------------------------------------------------
# Step 1 — base deps (always)
# ----------------------------------------------------------------------------
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python3 -c "import soundfile; print('[TTS] soundfile import OK')"

# ----------------------------------------------------------------------------
# Step 2 — provider-specific installs (selected by TTS_PROVIDER)
# ----------------------------------------------------------------------------
COPY requirements-piper.txt requirements-kokoro.txt requirements-chatterbox.txt requirements-qwen3.txt requirements-azure.txt ./

# Piper (GPL-3.0). Selected for TTS_PROVIDER=piper, or as the safe
# CPU-only fallback in `auto`.
RUN if [ "$TTS_PROVIDER" = "piper" ] || [ "$TTS_PROVIDER" = "auto" ]; then \
        echo "[TTS] Installing Piper (GPL-3.0)..." && \
        pip install --no-cache-dir -r requirements-piper.txt; \
    fi

# Kokoro (ONNX-based, no torch). Selected for TTS_PROVIDER=kokoro, or in auto.
RUN if [ "$TTS_PROVIDER" = "kokoro" ] || [ "$TTS_PROVIDER" = "auto" ]; then \
        echo "[TTS] Installing Kokoro ONNX..." && \
        pip install --no-cache-dir -r requirements-kokoro.txt; \
    fi

# ChatterBox needs torch (CUDA or CPU build) + an explicit dep list, then
# the package itself with --no-deps to skip its restrictive numpy pin.
RUN if [ "$TTS_PROVIDER" = "chatterbox" ]; then \
        echo "[TTS] Installing ChatterBox deps..." && \
        pip install --no-cache-dir -r requirements-chatterbox.txt && \
        if [ "$ENABLE_GPU" = "true" ]; then \
            pip install --no-cache-dir ${TORCH_PACKAGES:-torch torchaudio} --index-url ${TORCH_INDEX:-https://download.pytorch.org/whl/cu121}; \
        else \
            pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu; \
        fi && \
        pip install --no-cache-dir --no-deps "chatterbox-tts>=0.1.6" && \
        python3 -c "import torch, torchaudio; print('[TTS] chatterbox torch/torchaudio import OK')"; \
    fi

# Qwen3-TTS needs CUDA + torch 2.5.1+cu124 (CUDA-graph capture is
# unreliable below that). CPU-only Qwen3 builds are rejected here —
# they would never be real-time and silently disappoint.
RUN if [ "$TTS_PROVIDER" = "qwen3" ]; then \
        if [ "$ENABLE_GPU" != "true" ]; then \
            echo "[TTS] ERROR: TTS_PROVIDER=qwen3 requires ENABLE_GPU=true."; exit 1; \
        fi && \
        echo "[TTS] Installing ${TORCH_PACKAGES:-torch 2.5.1+cu124} for Qwen3..." && \
        pip install --no-cache-dir \
            ${TORCH_PACKAGES:-torch==2.5.1+cu124 torchaudio==2.5.1+cu124} \
            --index-url ${TORCH_INDEX:-https://download.pytorch.org/whl/cu124} && \
        echo "[TTS] Installing faster-qwen3-tts..." && \
        pip install --no-cache-dir -r requirements-qwen3.txt && \
        python3 -c "import torch, torchaudio; print('[TTS] qwen3 torch/torchaudio import OK')"; \
    fi

# Azure AI Speech. The Speech SDK is proprietary (see NOTICE.md), so only an
# image that was built for Azure carries it. No model, no GPU.
RUN if [ "$TTS_PROVIDER" = "azure" ]; then \
        echo "[TTS] Installing the Azure Speech SDK..." && \
        pip install --no-cache-dir -r requirements-azure.txt; \
    fi

# ----------------------------------------------------------------------------
# Step 3 — ONNX Runtime (only useful for Kokoro; skip otherwise)
# ----------------------------------------------------------------------------
# On ARM the GPU builds start at 1.29 and need CUDA 13, which the image doesn't
# have, so Kokoro runs on the processor there.
RUN if [ "$TTS_PROVIDER" = "kokoro" ] || [ "$TTS_PROVIDER" = "auto" ]; then \
        if [ "$ENABLE_GPU" = "true" ] && [ "$(dpkg --print-architecture)" != "arm64" ]; then \
            echo "[TTS] Installing onnxruntime-gpu..." && \
            pip install --no-cache-dir "onnxruntime-gpu>=1.16.0"; \
        else \
            echo "[TTS] Installing onnxruntime (CPU)..." && \
            pip install --no-cache-dir "onnxruntime>=1.16.0"; \
        fi; \
    fi

# ----------------------------------------------------------------------------
# Step 4 — model download scripts + gRPC code + source
# ----------------------------------------------------------------------------
COPY download_kokoro_models.py .
COPY download_piper_models.py .
COPY download_chatterbox_models.py .

COPY proto/ ./proto/
RUN python -m grpc_tools.protoc \
    -I./proto \
    --python_out=. \
    --grpc_python_out=. \
    ./proto/tts.proto

COPY src/ ./src/

# Bundled Qwen3 reference clip (Apache-2.0-compatible, recorded by STELLA).
# The init container copies it to /models/qwen3/ref_audio.mp3 on the PVC if
# the operator hasn't already staged their own clip there.
COPY assets/ ./assets/

# Default env
ENV TTS_PROVIDER=${TTS_PROVIDER}
ENV ONNX_PROVIDER=CPUExecutionProvider
ENV GRPC_PORT=50052
ENV KOKORO_CACHE_DIR=/root/.cache/kokoro
ENV PIPER_CACHE_DIR=/root/.cache/piper
ENV CHATTERBOX_CACHE_DIR=/root/.cache/chatterbox
ENV PYTHONUNBUFFERED=1

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD python -c "import grpc; channel = grpc.insecure_channel('localhost:50052'); grpc.channel_ready_future(channel).result(timeout=5)" || exit 1

EXPOSE 50052

CMD ["python", "src/tts_server.py"]
