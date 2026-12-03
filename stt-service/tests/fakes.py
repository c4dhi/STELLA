"""Test doubles for the Azure STT provider: SDK, VAD, clock, reaper, audio.

Everything here is pure Python: no Speech SDK, no sherpa-onnx, no models, no
network, and no threads unless a test asks for them. The seam is documented in
``conftest.py``: the module-global names ``azure_provider`` reaches the outside
world through (``speechsdk``, ``speech_audio``, ``create_vad``,
``find_vad_model``, ``time``). Nothing in the production source is changed to
make these usable.

Two knobs drive the audio path, not one. The RMS energy gate in ``_on_window``
runs BEFORE the VAD and short-circuits it:

    amp   -> whether the window passes the RMS gate at all
    speech-> what the (scripted) VAD says about a window that got past the gate

So "loud noise the VAD rejects" is ``speech=False, amp=SPEECH_AMP`` and "the
gate short-circuits the VAD" is ``speech=True, amp=QUIET_AMP`` plus an assertion
that ``vad.calls`` did not move.

pytest-only: these fakes rely on the caller having installed them with
``monkeypatch``.
"""

import asyncio
import json
import math
import threading
from collections import deque
from types import SimpleNamespace
from typing import List, Optional

import numpy as np


def run(coro):
    """Drive one coroutine to completion (``initialize`` / ``cleanup``)."""
    return asyncio.run(coro)

# --------------------------------------------------------------------------
# Audio helpers
# --------------------------------------------------------------------------
SAMPLE_RATE = 16000
WINDOW = 512                 # what ScriptedVAD.window_size() reports: 32 ms @ 16 kHz
MS_PER_WINDOW = 1000 * WINDOW // SAMPLE_RATE   # 32
SPEECH_AMP = 8000            # RMS ~0.17 -> well above the 0.008 gate
QUIET_AMP = 100              # RMS ~0.002 -> below the gate, VAD never consulted


def windows_for(ms: float) -> int:
    """Windows needed for a ``>= ms`` timer that STARTS on the first of them.

    The gate's silence timer works this way: the first silent window sets
    ``silence_start_time`` and is itself compared against it (elapsed 0), so
    one extra window is needed on top of ``ms``.

    Never hard-code a window count: a change to ``MS_PER_WINDOW`` or to a
    default would otherwise silently break twenty tests at once.
    """
    return math.ceil(ms / MS_PER_WINDOW) + 1


def windows_after(ms: float) -> int:
    """Windows needed for a ``>= ms`` timer whose start window already passed.

    The gate's continuation window works this way: ``pending_final_time`` is
    stamped by the window that entered MAYBE_ENDING, which has already been fed.
    """
    return math.ceil(ms / MS_PER_WINDOW)


def tone(samples: int = WINDOW, amp: int = SPEECH_AMP, freq: float = 220.0) -> np.ndarray:
    """Deterministic int16 sine. No fixture files anywhere in this suite."""
    t = np.arange(samples, dtype=np.float64) / SAMPLE_RATE
    return (amp * np.sin(2 * math.pi * freq * t)).astype(np.int16)


def speech_window(amp: int = SPEECH_AMP) -> np.ndarray:
    """One window loud enough to clear the RMS gate."""
    return tone(WINDOW, amp)


def quiet_window(amp: int = QUIET_AMP) -> np.ndarray:
    """One window too quiet to clear the RMS gate."""
    return tone(WINDOW, amp)


def silence_window() -> np.ndarray:
    return np.zeros(WINDOW, dtype=np.int16)


def rms_of(samples: np.ndarray) -> float:
    """The exact quantity ``_on_window`` gates on."""
    f = np.asarray(samples, dtype=np.float32) / 32768.0
    return float(np.sqrt(np.mean(f ** 2)))


def drive(session, vad, clock, *, speech: bool, windows: int = 1,
          amp: int = SPEECH_AMP, sample_rate: int = SAMPLE_RATE) -> list:
    """Feed ``windows`` VAD windows through ``process_audio``, one call each.

    ``process_audio`` reads the clock exactly once per call, so one window per
    call keeps the monotonic clock and the session's audio time in step: both
    move 32 ms per window. Returns the concatenation of every event the calls
    produced.
    """
    events = []
    payload = tone(WINDOW * sample_rate // SAMPLE_RATE, amp)
    for _ in range(windows):
        clock.advance(MS_PER_WINDOW)
        vad.default = speech
        events.extend(session.process_audio(payload.tobytes(), sample_rate))
    return events


def open_utterance(session, vad, clock, windows: int = 2) -> list:
    """IDLE -> SPEAKING."""
    return drive(session, vad, clock, speech=True, windows=windows)


def endpoint(session, vad, clock, max_windows: int = 60) -> list:
    """Feed silence until the gate leaves SPEAKING/MAYBE_ENDING.

    Stops the moment the state changes, so it never advances the clock into a
    flush budget. The *timing* of those transitions is asserted explicitly (and
    with :func:`windows_for`) in test_azure_session_vad.py; here it is scenery.
    """
    events = []
    for _ in range(max_windows):
        if session.state not in ("SPEAKING", "MAYBE_ENDING"):
            return events
        events.extend(drive(session, vad, clock, speech=False, windows=1))
    raise AssertionError(f"endpoint() gave up in state={session.state}")


# --------------------------------------------------------------------------
# Clock
# --------------------------------------------------------------------------
class FakeClock:
    """Stands in for the ``time`` module inside a provider's namespace.

    ``AzureSTTSession`` reads the monotonic clock once per ``process_audio``
    and threads that one value through every helper, so every deadline that
    waits on Azure or on the stream is a difference of this number. Replacing
    the whole module keeps the patch local to the provider.

    Two clocks, as in reality: ``monotonic()`` drives those deadlines, ``time()``
    is the wall clock used only to stamp events. ``step_wall()`` moves the wall
    clock alone, like NTP or a VM correcting its drift, so a test can prove a
    timer ignores it.
    """

    def __init__(self, start: float = 1_000_000.0) -> None:
        self._now = float(start)
        self._wall_offset = 0.0
        self._lock = threading.Lock()

    def monotonic(self) -> float:
        return self._now

    def time(self) -> float:
        return self._now + self._wall_offset

    def step_wall(self, seconds: float) -> None:
        """Step the wall clock without any time passing."""
        with self._lock:
            self._wall_offset += seconds

    def advance(self, ms: float) -> float:
        # Locked so the concurrency tests cannot lose an update and make time
        # appear to stand still.
        with self._lock:
            self._now += ms / 1000.0
            return self._now

    def sleep(self, seconds):  # pragma: no cover - guard, never legitimately hit
        raise AssertionError(
            "the default tier must not sleep; advance the FakeClock instead"
        )


# --------------------------------------------------------------------------
# VAD
# --------------------------------------------------------------------------
class ScriptedVAD:
    """Duck-types ``sherpa_onnx.VadModel``, and is just as stateful.

    The real model carries per-stream recurrent state and is neither reentrant
    nor thread-safe. This fake models exactly that: the first caller claims the
    instance, and a second one is a corruption, recorded in ``violations`` and
    then raised the way the real thing fails ("NULL input supplied for input
    h"). That list is the oracle for "one VAD per session".
    """

    def __init__(self, threshold: float = 0.5, default: bool = False,
                 violations: Optional[list] = None, model_path: Optional[str] = None,
                 owner_of=lambda: threading.current_thread().name) -> None:
        self.threshold = float(threshold)
        self.window_samples = WINDOW
        self.model_path = model_path or "<fake>"
        self.default = default
        self.script: deque = deque()
        self.calls = 0
        self.resets = 0
        self.violations = violations if violations is not None else []
        self._owner = None
        self._owner_of = owner_of

    # -- the VadModel surface ------------------------------------------------
    def window_size(self) -> int:
        return self.window_samples

    def is_speech(self, window) -> bool:
        samples = np.asarray(window, dtype=np.float32)
        if samples.shape[0] != self.window_samples:
            # The real model is only defined on its own window size.
            raise ValueError(
                f"is_speech expects exactly {self.window_samples} samples, "
                f"got {samples.shape[0]}"
            )
        self._claim("is_speech")
        self.calls += 1
        return bool(self.script.popleft()) if self.script else bool(self.default)

    def reset(self) -> None:
        self._claim("reset")
        self.resets += 1

    # -- ownership ----------------------------------------------------------
    def _claim(self, what: str) -> None:
        who = self._owner_of()
        if self._owner is None:
            self._owner = who
        elif self._owner != who:
            self.violations.append(f"{what} from {who} on a VAD owned by {self._owner}")
            raise RuntimeError("NULL input supplied for input h")


def make_vad_factory(default: bool = False, construct_error: Optional[Exception] = None):
    """A stand-in for ``azure_provider.create_vad``, with a registry of its work.

    Returned fresh per test so no state crosses tests. ``.registry.instances``
    is what proves one VAD per session; ``.registry.violations`` is what proves
    they were never shared.
    """
    registry = SimpleNamespace(instances=[], violations=[], calls=[])

    def _create(model_path, threshold):
        registry.calls.append((model_path, threshold))
        if construct_error is not None:
            raise construct_error
        vad = ScriptedVAD(threshold=threshold, default=default,
                          violations=registry.violations, model_path=model_path)
        registry.instances.append(vad)
        return vad

    _create.registry = registry
    return _create


# --------------------------------------------------------------------------
# Speech SDK
# --------------------------------------------------------------------------
class FakeSignal:
    """One SDK event signal. ``fire`` is synchronous on the calling thread.

    That is what makes callback ordering scriptable: a test fires
    ``recognized`` then ``session_stopped`` in exactly the order the real SDK
    delivers them. Firing from a worker thread (the concurrency tests) is just
    calling ``fire`` from that thread.
    """

    def __init__(self, name: str) -> None:
        self.name = name
        self.handlers: list = []
        self.disconnect_calls = 0

    def connect(self, handler) -> None:
        self.handlers.append(handler)

    def disconnect_all(self) -> None:
        self.disconnect_calls += 1
        self.handlers = []

    def fire(self, evt) -> None:
        for handler in list(self.handlers):
            handler(evt)


class FakeResultFuture:
    """What ``*_continuous_recognition_async`` hands back.

    The real one releases its native async handle only inside ``get()``, so
    "every future that was handed out ends up resolved" is the assertion that
    guards the handle leak ``_AsyncHandleReaper`` exists to prevent.
    """

    def __init__(self, what: str, registry: list) -> None:
        self.what = what
        self.resolved = False
        registry.append(self)

    def get(self):
        self.resolved = True
        return None


class FakeSpeechRecognizer:
    def __init__(self, speech_config=None, audio_config=None, language=None) -> None:
        self.speech_config = speech_config
        self.audio_config = audio_config
        #: The locale this recognizer was built for.
        self.language = language
        self.session_started = FakeSignal("session_started")
        #: The real SDK reports the start of each recognition on its own
        #: thread, before any other event of it. The fake does so inside the
        #: start call; a test that needs to place it itself turns this off and
        #: fires ``session_started`` by hand.
        self.auto_session_started = True
        self.recognizing = FakeSignal("recognizing")
        self.recognized = FakeSignal("recognized")
        self.canceled = FakeSignal("canceled")
        self.session_stopped = FakeSignal("session_stopped")
        self.calls: List[str] = []
        self.futures: List[FakeResultFuture] = []
        self.fail_on_start = False
        self.fail_on_stop = False

    @property
    def signals(self):
        return (self.session_started, self.recognizing, self.recognized,
                self.canceled, self.session_stopped)

    def start_continuous_recognition_async(self):
        self.calls.append("start")
        if self.fail_on_start:
            raise RuntimeError("start blew up")
        future = FakeResultFuture("start", self.futures)
        if self.auto_session_started:
            self.session_started.fire(session_started_event())
        return future

    def stop_continuous_recognition_async(self):
        self.calls.append("stop")
        if self.fail_on_stop:
            raise RuntimeError("stop blew up")
        return FakeResultFuture("stop", self.futures)


class FakePushAudioInputStream:
    def __init__(self, stream_format=None) -> None:
        self.stream_format = stream_format
        self.writes: List[bytes] = []
        self.closes = 0

    def write(self, payload: bytes) -> None:
        self.writes.append(bytes(payload))

    def close(self) -> None:
        self.closes += 1

    @property
    def total_samples(self) -> int:
        return sum(len(w) for w in self.writes) // 2


class FakeSpeechConfig:
    """Attribute bag. It never holds the key — only ``has_key``.

    No fake, fixture or failure message in this suite can print a secret.
    """

    def __init__(self, subscription=None, region=None, endpoint=None, **kwargs) -> None:
        self.has_key = bool(subscription)
        self.key_length = len(subscription or "")
        self.region = region
        self.endpoint = endpoint
        self.extra = kwargs
        self.properties = {}
        self.profanity = None
        self.speech_recognition_language = None
        self.output_format = None
        self.endpoint_id = None

    def set_profanity(self, option) -> None:
        self.profanity = option

    def set_property(self, property_id, value) -> None:
        self.properties[property_id] = value


def speech_sdk():
    """A stand-in for the ``speechsdk`` module global in ``azure_provider``."""
    recognizers: List[FakeSpeechRecognizer] = []
    configs: List[FakeSpeechConfig] = []
    # What the NEXT recognizers are born with. A session builds its recognizer
    # at its first utterance, so a test cannot reach it before its first start.
    new_recognizers = SimpleNamespace(fail_on_start=False)

    def _recognizer(speech_config=None, audio_config=None, language=None):
        recognizer = FakeSpeechRecognizer(speech_config, audio_config, language=language)
        recognizer.fail_on_start = new_recognizers.fail_on_start
        recognizers.append(recognizer)
        return recognizer

    def _config(**kwargs):
        config = FakeSpeechConfig(**kwargs)
        configs.append(config)
        return config

    return SimpleNamespace(
        SpeechRecognizer=_recognizer,
        SpeechConfig=_config,
        ResultReason=SimpleNamespace(RecognizedSpeech="RecognizedSpeech", NoMatch="NoMatch"),
        CancellationReason=SimpleNamespace(
            Error="Error", EndOfStream="EndOfStream", CancelledByUser="CancelledByUser"
        ),
        OutputFormat=SimpleNamespace(Detailed="Detailed", Simple="Simple"),
        ProfanityOption=SimpleNamespace(Raw="Raw", Masked="Masked", Removed="Removed"),
        PropertyId=SimpleNamespace(
            Speech_SegmentationSilenceTimeoutMs="Speech_SegmentationSilenceTimeoutMs",
            Speech_SegmentationMaximumTimeMs="Speech_SegmentationMaximumTimeMs",
        ),
        new_recognizers=new_recognizers,
        recognizers=recognizers,
        configs=configs,
    )


def speech_audio():
    """A stand-in for the ``speech_audio`` module global in ``azure_provider``."""
    streams: List[FakePushAudioInputStream] = []
    formats: List[dict] = []
    audio_configs: List[SimpleNamespace] = []

    def _format(**kwargs):
        formats.append(dict(kwargs))
        return SimpleNamespace(**kwargs)

    def _push_stream(stream_format=None):
        stream = FakePushAudioInputStream(stream_format)
        streams.append(stream)
        return stream

    def _audio_config(stream=None):
        config = SimpleNamespace(stream=stream)
        audio_configs.append(config)
        return config

    return SimpleNamespace(
        AudioStreamFormat=_format,
        PushAudioInputStream=_push_stream,
        AudioConfig=_audio_config,
        streams=streams,
        formats=formats,
        audio_configs=audio_configs,
    )


# -- event builders (the real Azure "Detailed" shapes) ----------------------
def detailed_json(text: str, confidence: float) -> str:
    return json.dumps({
        "RecognitionStatus": "Success",
        "DisplayText": text,
        "NBest": [{"Confidence": confidence, "Lexical": text.lower(), "Display": text}],
        # Present on real results too; a recognizer built for one locale
        # reports no usable level here.
        "PrimaryLanguage": {"Language": "", "Confidence": "Unknown"},
    })


def recognized_event(text: str, confidence: float = 0.877, json_payload=None):
    result = SimpleNamespace(
        text=text,
        reason="RecognizedSpeech",
        json=detailed_json(text, confidence) if json_payload is None else json_payload,
    )
    return SimpleNamespace(result=result)


def nomatch_event():
    return SimpleNamespace(result=SimpleNamespace(
        text="", reason="NoMatch", json=json.dumps({"RecognitionStatus": "NoMatch"})
    ))


def recognizing_event(text: str):
    return SimpleNamespace(result=SimpleNamespace(text=text, reason="RecognizingSpeech", json="{}"))


def cancel_event(reason: str = "EndOfStream", code: str = "", details: str = ""):
    return SimpleNamespace(cancellation_details=SimpleNamespace(
        reason=reason, code=code, error_details=details
    ))


def session_started_event():
    return SimpleNamespace(session_id="fake-session")


def session_stopped_event():
    return SimpleNamespace(session_id="fake-session")


class Latest:
    """The newest entry of one of the fake SDK's registries, resolved on use.

    A session builds its recognizer and push stream at its first utterance (and
    again when its locale changes), so a fixture cannot hand them out up front.
    Attribute access and assignment go to whichever object is the newest one at
    that moment.
    """

    def __init__(self, registry: list, what: str) -> None:
        object.__setattr__(self, "_registry", registry)
        object.__setattr__(self, "_what", what)

    def _target(self):
        if not self._registry:
            raise AssertionError(
                f"no {self._what} yet: the session builds it at its first utterance")
        return self._registry[-1]

    def __getattr__(self, name):
        return getattr(self._target(), name)

    def __setattr__(self, name, value):
        setattr(self._target(), name, value)


class Bridge:
    """Fires SDK callbacks at a session the way the real SDK threads do.

    Ordering is the contract: Azure delivers a run's ``recognized`` BEFORE the
    ``canceled(EndOfStream)`` / ``session_stopped`` pair that ends the run, and
    both halves of that pair arrive for every stop. Tests that need to prove
    late-event handling fire the halves by hand instead of using ``stopped()``.
    """

    def __init__(self, recognizer: FakeSpeechRecognizer) -> None:
        self.recognizer = recognizer

    def partial(self, text: str) -> None:
        self.recognizer.recognizing.fire(recognizing_event(text))

    def final(self, text: str, confidence: float = 0.877, json_payload=None) -> None:
        self.recognizer.recognized.fire(recognized_event(text, confidence, json_payload))

    def nomatch(self) -> None:
        self.recognizer.recognized.fire(nomatch_event())

    def end_of_stream(self) -> None:
        self.recognizer.canceled.fire(cancel_event("EndOfStream"))

    def session_started(self) -> None:
        self.recognizer.session_started.fire(session_started_event())

    def session_stopped(self) -> None:
        self.recognizer.session_stopped.fire(session_stopped_event())

    def stopped(self) -> None:
        """Both halves of a normal stop, in the order the SDK delivers them."""
        self.end_of_stream()
        self.session_stopped()

    def error(self, code: str = "401", details: str = "Invalid subscription key") -> None:
        self.recognizer.canceled.fire(cancel_event("Error", code, details))


# --------------------------------------------------------------------------
# Reapers
# --------------------------------------------------------------------------
class InlineReaper:
    """Runs submitted work immediately and records the labels in order.

    The default, because it makes ``close()`` / teardown ordering assertable
    with no threads at all.
    """

    def __init__(self) -> None:
        self.labels: List[str] = []
        self.shutdowns = 0

    def submit(self, work, what: str) -> None:
        self.labels.append(what)
        work()

    def resolve(self, future, what: str) -> None:
        if future is not None:
            self.submit(future.get, what)

    def shutdown(self, timeout: float = 5.0) -> None:
        self.shutdowns += 1


class RecordingReaper:
    """Records work without running it: proves ``.get()`` never runs inline."""

    def __init__(self) -> None:
        self.work: List[tuple] = []
        self.shutdowns = 0

    @property
    def labels(self) -> List[str]:
        return [what for _, what in self.work]

    def submit(self, work, what: str) -> None:
        self.work.append((work, what))

    def resolve(self, future, what: str) -> None:
        if future is not None:
            self.submit(future.get, what)

    def run_all(self) -> None:
        for work, _ in self.work:
            work()
        self.work = []

    def shutdown(self, timeout: float = 5.0) -> None:
        self.shutdowns += 1
