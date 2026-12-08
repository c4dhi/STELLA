"""The real Silero VAD, as the Azure provider loads it.

Needs sherpa-onnx and the model on disk, and is skipped where they are absent:

    cd stt-service && SILERO_VAD_CACHE_DIR=~/.cache/silero-vad \
        python -m pytest -m needs_vad_model

Everything else in the Azure tests scripts the VAD's answers; this is the one
place that checks the model itself is found, loads, and is configured the way
the session relies on.
"""

import numpy as np
import pytest

pytestmark = pytest.mark.needs_vad_model

SAMPLE_RATE = 16000


@pytest.fixture
def model(azure_module):
    return azure_module.create_vad(azure_module.find_vad_model(), 0.5)


def _tone_burst(window, windows, amp=0.3, freq=180.0):
    """A harmonic buzz: not speech, but enough like a voice to cross the gate."""
    t = np.arange(window * windows, dtype=np.float32) / SAMPLE_RATE
    wave = sum(np.sin(2 * np.pi * freq * k * t) / k for k in range(1, 12))
    wave *= amp / np.max(np.abs(wave))
    wave *= 0.5 * (1 + np.sin(2 * np.pi * 4 * t))       # a syllable rhythm
    return wave.astype(np.float32).reshape(windows, window)


def test_the_model_is_found_where_the_sherpa_provider_looks(azure_module):
    path = azure_module.find_vad_model()
    assert path and path.endswith("silero_vad.onnx")


def test_the_model_reports_its_own_window(model):
    # The session asks the model and never assumes a size.
    assert model.window_size() > 0


def test_silence_is_not_speech(model):
    silence = np.zeros(model.window_size(), dtype=np.float32)
    assert [bool(model.is_speech(silence)) for _ in range(20)] == [False] * 20


def test_the_models_own_hysteresis_is_switched_off(model):
    """The gate owns "how long until it counts" in both directions. The model
    would otherwise add 0.25 s before it reports speech and 0.5 s before it
    stops, on top of the gate's own timers: measured, speech_started came about
    250 ms late and every turn ended about 540 ms late."""
    window = model.window_size()
    assert model.min_speech_duration_samples() < window
    assert model.min_silence_duration_samples() < window


def test_each_instance_has_its_own_state(azure_module):
    """One per session: the model is recurrent, and resetting one stream's
    model must not touch another's."""
    path = azure_module.find_vad_model()
    first, second = azure_module.create_vad(path, 0.5), azure_module.create_vad(path, 0.5)
    window = first.window_size()
    burst, silence = _tone_burst(window, 12), np.zeros(window, dtype=np.float32)

    alone = [bool(first.is_speech(w)) for w in burst]
    first.reset()
    # The same audio again, with a second model fed something else in between.
    interleaved = []
    for w in burst:
        second.is_speech(silence)
        interleaved.append(bool(first.is_speech(w)))
        second.reset()

    assert interleaved == alone
