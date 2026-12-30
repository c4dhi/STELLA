"""Whisper on PyTorch, for machines faster-whisper has no GPU build for (#1203).

faster-whisper computes with CTranslate2, which publishes no CUDA build for ARM.
OpenAI's own ``openai-whisper`` runs the same models on PyTorch, which does.
``WhisperModel`` here offers the part of faster-whisper's class of that name
that stt-service uses, so whisper_provider.py works with either one.
"""

import os
import threading
from types import SimpleNamespace
from typing import Iterator, Optional, Tuple

import numpy as np
import torch
import whisper


def model_file(model_size: str, download_root: str) -> str:
    """Where openai-whisper keeps this model's weights. Raises on an unknown name."""
    url = whisper._MODELS.get(model_size)
    if url is None:
        raise ValueError(f"Unknown WHISPER_MODEL '{model_size}'. Known: {', '.join(whisper.available_models())}")
    return os.path.join(download_root, os.path.basename(url))


class WhisperModel:
    def __init__(
        self,
        model_size: str,
        device: str = "cuda",
        compute_type: str = "float16",
        download_root: Optional[str] = None,
        local_files_only: bool = False,
    ) -> None:
        path = model_file(model_size, download_root)
        if local_files_only and not os.path.isfile(path):
            raise FileNotFoundError(f"{path} is missing; download_whisper_model.py fetches it")
        # openai-whisper knows half and full precision only. int8 is a CPU
        # setting of CTranslate2; here it means full precision, as on any CPU.
        self._fp16 = device.startswith("cuda") and compute_type == "float16"
        self._model = whisper.load_model(model_size, device=device, download_root=download_root)
        # One decode at a time. openai-whisper hangs its cache on the shared
        # model, so two decodes at once mix up each other's words: measured with
        # 4 at once, 0 of 24 came out right without this lock and 24 of 24 with
        # it. More copies of the model don't raise the throughput.
        self._lock = threading.Lock()

    def transcribe(
        self,
        audio,
        language: Optional[str] = None,
        beam_size: int = 5,
        initial_prompt: Optional[str] = None,
        temperature: float = 0.0,
        condition_on_previous_text: bool = False,
        word_timestamps: bool = False,
        compression_ratio_threshold: Optional[float] = 2.4,
        log_prob_threshold: Optional[float] = -1.0,
        no_speech_threshold: Optional[float] = 0.6,
        vad_filter: bool = False,
    ) -> Tuple[Iterator[SimpleNamespace], SimpleNamespace]:
        if vad_filter:
            raise ValueError("vad_filter is not supported; the speech gate already does this")
        # The provider's buffers can be float64, which faster-whisper converts itself.
        audio = np.asarray(audio, dtype=np.float32)
        with self._lock, torch.inference_mode():
            probability = 1.0
            if language is None:
                language, probability = self._detect_language(audio)
            result = self._model.transcribe(
                audio,
                language=language,
                beam_size=beam_size if beam_size > 1 else None,
                initial_prompt=initial_prompt,
                temperature=temperature,
                condition_on_previous_text=condition_on_previous_text,
                word_timestamps=word_timestamps,
                compression_ratio_threshold=compression_ratio_threshold,
                logprob_threshold=log_prob_threshold,
                no_speech_threshold=no_speech_threshold,
                fp16=self._fp16,
            )
        info = SimpleNamespace(language=language, language_probability=probability)
        return iter([SimpleNamespace(**segment) for segment in result["segments"]]), info

    def _detect_language(self, audio) -> Tuple[str, float]:
        """The spoken language and how sure the model is. transcribe() keeps the second to itself."""
        if not self._model.is_multilingual:
            return "en", 1.0
        mel = whisper.log_mel_spectrogram(whisper.pad_or_trim(audio), self._model.dims.n_mels)
        mel = mel.to(self._model.device, torch.float16 if self._fp16 else torch.float32)
        _, probabilities = self._model.detect_language(mel)
        language = max(probabilities, key=probabilities.get)
        return language, float(probabilities[language])
