"""pytorch_whisper: the faster-whisper interface over openai-whisper (#1203).

torch and whisper are stand-ins, so this runs without either installed.
"""

import contextlib
import os
import sys
import threading
import time
from types import ModuleType, SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src")))

AUDIO = np.zeros(1600)  # float64, as the provider sends it


class FakeModel:
    is_multilingual = True
    device = "cuda"
    dims = SimpleNamespace(n_mels=128)

    def __init__(self):
        self.calls = []
        self.running = 0
        self.most_at_once = 0

    def transcribe(self, audio, **options):
        assert audio.dtype == np.float32  # PyTorch refuses to mix it with float64
        self.running += 1
        self.most_at_once = max(self.most_at_once, self.running)
        time.sleep(0.005)  # long enough for a second thread to overlap
        self.running -= 1
        self.calls.append(options)
        segment = {"text": " Guten Tag.", "avg_logprob": -0.2, "no_speech_prob": 0.01, "compression_ratio": 1.1}
        return {"language": options["language"], "segments": [segment]}

    def detect_language(self, mel):
        return None, {"en": 0.1, "de": 0.9}


@pytest.fixture
def engine(monkeypatch):
    torch = ModuleType("torch")
    torch.inference_mode = contextlib.nullcontext
    torch.float16, torch.float32 = "float16", "float32"
    whisper = ModuleType("whisper")
    whisper._MODELS = {"turbo": "https://example.org/large-v3-turbo.pt"}
    whisper.available_models = lambda: list(whisper._MODELS)
    whisper.fake = FakeModel()
    whisper.load_model = lambda *args, **kwargs: whisper.fake
    whisper.pad_or_trim = lambda audio: audio
    whisper.log_mel_spectrogram = lambda audio, n_mels: SimpleNamespace(to=lambda *args: "mel")
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "whisper", whisper)
    monkeypatch.delitem(sys.modules, "providers.pytorch_whisper", raising=False)
    import providers.pytorch_whisper as module
    yield SimpleNamespace(module=module, fake=whisper.fake)
    sys.modules.pop("providers.pytorch_whisper", None)


def test_returns_what_the_provider_reads(engine, tmp_path):
    model = engine.module.WhisperModel("turbo", download_root=str(tmp_path))
    segments, info = model.transcribe(AUDIO, language="de", beam_size=3, log_prob_threshold=-1.0)
    (segment,) = list(segments)
    assert (segment.text, segment.avg_logprob, segment.no_speech_prob, segment.compression_ratio) == (
        " Guten Tag.", -0.2, 0.01, 1.1)
    assert (info.language, info.language_probability) == ("de", 1.0)
    options = engine.fake.calls[0]
    assert options["beam_size"] == 3
    assert options["logprob_threshold"] == -1.0
    assert options["fp16"] is True


def test_beam_of_one_is_greedy(engine, tmp_path):
    engine.module.WhisperModel("turbo", download_root=str(tmp_path)).transcribe(AUDIO, language="de", beam_size=1)
    assert engine.fake.calls[0]["beam_size"] is None


def test_detects_the_language_and_how_sure_it_is(engine, tmp_path):
    _, info = engine.module.WhisperModel("turbo", download_root=str(tmp_path)).transcribe(AUDIO)
    assert (info.language, info.language_probability) == ("de", 0.9)
    assert engine.fake.calls[0]["language"] == "de"


def test_one_decode_at_a_time(engine, tmp_path):
    model = engine.module.WhisperModel("turbo", download_root=str(tmp_path))
    threads = [threading.Thread(target=model.transcribe, args=(AUDIO,), kwargs={"language": "de"}) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(engine.fake.calls) == 8
    assert engine.fake.most_at_once == 1


def test_missing_weights_say_so(engine, tmp_path):
    with pytest.raises(FileNotFoundError, match="download_whisper_model.py"):
        engine.module.WhisperModel("turbo", download_root=str(tmp_path), local_files_only=True)


def test_unknown_model_lists_the_known_ones(engine, tmp_path):
    with pytest.raises(ValueError, match="turbo"):
        engine.module.WhisperModel("huge", download_root=str(tmp_path))
