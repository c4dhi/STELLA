"""In-process stand-ins for the tts-service suite.

Everything `tts_server` touches outside its own module can be replaced from
here: the provider classes it selects from, the gRPC server `serve()` starts,
and the Azure Speech SDK.

`providers/azure_provider.py` reaches the SDK through exactly two module
globals, `speechsdk` and `AZURE_SDK_AVAILABLE`, and every SDK name it uses is
looked up on `speechsdk` at call time. So the whole SDK can be replaced with
`monkeypatch.setattr(azure_provider, "speechsdk", FakeSpeechSDK())` and no
production code has to change. conftest's `azure_sdk` fixture does that for
every default-tier Azure test.

The one non-obvious part is `read_data`. The real SDK takes a `bytes` buffer
and fills it IN PLACE through ctypes. A fake that merely *returns* bytes fills
nothing, so every audio assertion would see silence and look like a provider
bug. `FakeAudioDataStream.read_data` therefore memmoves into the caller's
buffer exactly as the real one does.

Nothing here ever holds a real credential: `FakeSpeechConfig` records only
whether a subscription key was passed, never its value, so no assertion failure
can print a secret.

This module is imported by the tests, not run directly.
"""

import asyncio
import ctypes
import os
import threading

import numpy as np

# Upper bound on one test's coroutine. Working code never reaches it; it exists
# so that a deadlock fails as a named test instead of hanging the run. Override
# with TTS_TEST_TIMEOUT when debugging under a breakpoint.
DEFAULT_SCENARIO_TIMEOUT = float(os.getenv("TTS_TEST_TIMEOUT", "60"))


# ---------------------------------------------------------------------------
# audio helpers (no binary fixtures anywhere: everything is generated)
# ---------------------------------------------------------------------------

def ramp_pcm(n_samples: int) -> bytes:
    """`n_samples` int16 samples with a distinct, checkable value each.

    A ramp rather than a tone so a test can assert the provider handed back the
    *exact* samples the SDK produced, in order, without a tolerance.
    """
    return (np.arange(n_samples, dtype=np.int32) % 30000).astype(np.int16).tobytes()


def ramp_float32(n_samples: int) -> np.ndarray:
    """What `synthesize()` must return for `ramp_pcm(n_samples)`."""
    return np.frombuffer(ramp_pcm(n_samples), dtype=np.int16).astype(np.float32) / 32768.0


def run(coro, timeout: float = None):
    """Drive one coroutine to completion, or fail if it deadlocks.

    The tests that use this are plain sync functions, so they run without an
    asyncio plugin.

    SystemExit is carried out of the loop instead of being raised inside it, so
    that `serve()`'s deliberate `raise SystemExit(1)` is assertable. asyncio's
    Task special-cases SystemExit: it stores it *and* re-raises it into the
    event loop, which then tears down mid-flight, and the resulting "Task
    exception was never retrieved" traceback varies with the Python version.
    The caller sees the same exception object either way, raised in its own
    frame.
    """
    limit = DEFAULT_SCENARIO_TIMEOUT if timeout is None else timeout

    async def guarded():
        try:
            return await asyncio.wait_for(coro, limit)
        except (asyncio.TimeoutError, TimeoutError):
            raise AssertionError(
                f"the scenario deadlocked: it made no progress for {limit}s. "
                f"Set TTS_TEST_TIMEOUT to raise this bound."
            ) from None
        except SystemExit as exc:
            return _CarriedSystemExit(exc)

    outcome = asyncio.run(guarded())
    if isinstance(outcome, _CarriedSystemExit):
        raise outcome.exc
    return outcome


class _CarriedSystemExit:
    """A SystemExit smuggled out of the event loop by `run`. See its docstring."""

    __slots__ = ("exc",)

    def __init__(self, exc: SystemExit):
        self.exc = exc


# ---------------------------------------------------------------------------
# SDK enum / value stand-ins
# ---------------------------------------------------------------------------

class FakeStreamStatus:
    NoData = "NoData"
    PartialData = "PartialData"
    AllData = "AllData"
    Canceled = "Canceled"


class FakeCancellationReason:
    Error = "Error"
    EndOfStream = "EndOfStream"


class FakeSpeechSynthesisOutputFormat:
    """The one format the provider asks for, and a wrong one to compare with.

    The values are strings so an assertion failure names the format instead of
    printing an opaque enum repr.
    """

    Raw24Khz16BitMonoPcm = "Raw24Khz16BitMonoPcm"
    Riff24Khz16BitMonoPcm = "Riff24Khz16BitMonoPcm"


class FakeCancellationDetails:
    def __init__(self, reason=FakeCancellationReason.Error, error_code="BadRequest",
                 error_details="Voice does not exist"):
        self.reason = reason
        self.error_code = error_code
        self.error_details = error_details


# ---------------------------------------------------------------------------
# streaming
# ---------------------------------------------------------------------------

class ReadGate:
    """A barrier inside `read_data`, so a test can prove streaming is lazy.

    `allow` reads return immediately; the next one blocks until `open()` is
    called. Because `read_data` runs in the default executor, blocking it does
    not park the event loop: the test awaits the first frame, checks that the
    rest of the audio has demonstrably not been read yet, then opens the gate.

    `timeout` exists only so a broken test fails with a message instead of
    hanging the suite; it is never reached on the happy path, and no assertion
    anywhere depends on wall-clock duration.
    """

    def __init__(self, allow: int = 1, timeout: float = 10.0):
        self.allow = allow
        self.timeout = timeout
        self._event = threading.Event()
        self.blocked_at = None

    def open(self) -> None:
        self._event.set()

    def check(self, read_index: int) -> None:
        if read_index <= self.allow:
            return
        self.blocked_at = read_index
        if not self._event.wait(self.timeout):
            raise AssertionError(
                f"ReadGate was never opened; read #{read_index} blocked for "
                f"{self.timeout}s"
            )


class FakeSynthesisHandle:
    """What `start_speaking_*_async().get()` returns, and what
    `speechsdk.AudioDataStream(...)` is then constructed from."""

    def __init__(self, payload: bytes, status: str, cancellation_details, gate):
        self.payload = payload
        self.status = status
        self.cancellation_details = cancellation_details
        self.gate = gate


class FakeAudioDataStream:
    """Fills the caller's buffer in place, exactly like the real SDK."""

    def __init__(self, handle: FakeSynthesisHandle):
        self._payload = handle.payload
        self._pos = 0
        self._gate = handle.gate
        self.status = handle.status
        self.cancellation_details = handle.cancellation_details
        self.reads = 0
        self.buffer_sizes = []

    def read_data(self, buffer) -> int:
        self.reads += 1
        self.buffer_sizes.append(len(buffer))
        if self._gate is not None:
            self._gate.check(self.reads)
        remaining = len(self._payload) - self._pos
        n = min(len(buffer), remaining)
        if n <= 0:
            return 0
        # The real SDK writes through a ctypes pointer into the caller's
        # buffer. Reproduce that rather than returning bytes, or the provider's
        # np.frombuffer(buffer, ...) reads zeros and every audio assertion in
        # the suite silently passes on silence.
        ctypes.memmove(buffer, self._payload[self._pos:self._pos + n], n)
        self._pos += n
        return n


# ---------------------------------------------------------------------------
# synthesizer / config
# ---------------------------------------------------------------------------

class FakeResultFuture:
    """What `*_async()` returns. `get()` blocks in the real SDK until the
    operation is accepted; `entered` / `release` let a test hold it there."""

    def __init__(self, value=None, error=None, entered=None, release=None):
        self._value = value
        self._error = error
        self._entered = entered
        self._release = release
        self.resolved = False

    def get(self):
        self.resolved = True
        if self._entered is not None:
            self._entered.set()
        if self._release is not None and not self._release.wait(10):
            raise AssertionError("the test never released this start")
        if self._error is not None:
            raise self._error
        return self._value


class FakeSpeechConfig:
    """Attribute bag matching what the provider sets on a real SpeechConfig.

    Deliberately stores `has_key` rather than the key: an assertion failure or
    a `-vv` repr must never be able to leak a credential.
    """

    def __init__(self, subscription=None, region=None):
        self.has_key = bool(subscription)
        self.key_length = len(subscription or "")
        self.region = region
        self.output_format = None
        self.speech_synthesis_voice_name = None
        self.properties = {}

    def set_speech_synthesis_output_format(self, fmt):
        self.output_format = fmt

    def set_property(self, prop, value):
        self.properties[prop] = value

    def __repr__(self):
        return (f"FakeSpeechConfig(has_key={self.has_key}, region={self.region!r}, "
                f"voice={self.speech_synthesis_voice_name!r}, format={self.output_format!r})")


class FakeSpeechSynthesizer:
    """Records what was asked of it; hands back a scripted audio payload.

    Per-instance overrides (`payload`, `status`, `cancellation_details`,
    `gate`) fall back to the SDK-wide defaults, so the common case is one
    setting on the fake SDK and the awkward cases are one setting on one lane.
    """

    _UNSET = object()

    def __init__(self, sdk, speech_config=None, audio_config=None):
        self.sdk = sdk
        self.speech_config = speech_config
        self.audio_config = audio_config
        self.text_calls = []
        self.ssml_calls = []
        # Every synthesis request in order, as ('text'|'ssml', body).
        self.calls = []
        self.stops = 0
        self.start_error = None
        self.stop_error = None
        # threading.Events: set when a start's get() is entered / to let it go.
        self.start_entered = None
        self.start_release = None
        self.payload = None
        self.status = None
        self.gate = None
        self.cancellation_details = self._UNSET

    # -- test-facing -------------------------------------------------------
    def reset_calls(self):
        self.text_calls.clear()
        self.ssml_calls.clear()
        self.calls.clear()
        self.stops = 0

    # -- SDK surface -------------------------------------------------------
    def _handle(self):
        details = (self.sdk.default_cancellation
                   if self.cancellation_details is self._UNSET
                   else self.cancellation_details)
        return FakeSynthesisHandle(
            payload=self.sdk.default_payload if self.payload is None else self.payload,
            status=self.sdk.default_status if self.status is None else self.status,
            cancellation_details=details,
            gate=self.sdk.default_gate if self.gate is None else self.gate,
        )

    def start_speaking_text_async(self, text):
        self.text_calls.append(text)
        self.calls.append(("text", text))
        if self.start_error is not None:
            return FakeResultFuture(error=self.start_error)
        return FakeResultFuture(self._handle(), entered=self.start_entered,
                                release=self.start_release)

    def start_speaking_ssml_async(self, ssml):
        self.ssml_calls.append(ssml)
        self.calls.append(("ssml", ssml))
        if self.start_error is not None:
            return FakeResultFuture(error=self.start_error)
        return FakeResultFuture(self._handle(), entered=self.start_entered,
                                release=self.start_release)

    def stop_speaking_async(self):
        self.stops += 1
        if self.stop_error is not None:
            return FakeResultFuture(error=self.stop_error)
        return FakeResultFuture(None)


class FakeSpeechSDK:
    """Stands in for the `speechsdk` module global in azure_provider.py."""

    StreamStatus = FakeStreamStatus
    CancellationReason = FakeCancellationReason
    SpeechSynthesisOutputFormat = FakeSpeechSynthesisOutputFormat

    def __init__(self, payload: bytes = None):
        self.configs = []
        self.synthesizers = []
        self.streams = []
        self.factory_calls = 0
        self.factory_error = None
        self.default_payload = ramp_pcm(1200) if payload is None else payload
        self.default_status = FakeStreamStatus.AllData
        self.default_cancellation = None
        self.default_gate = None

    # -- SDK surface (callables, looked up on the module global at call time)
    def SpeechConfig(self, subscription=None, region=None):
        cfg = FakeSpeechConfig(subscription=subscription, region=region)
        self.configs.append(cfg)
        return cfg

    def SpeechSynthesizer(self, speech_config=None, audio_config=None):
        self.factory_calls += 1
        if self.factory_error is not None:
            raise self.factory_error
        synth = FakeSpeechSynthesizer(self, speech_config, audio_config)
        self.synthesizers.append(synth)
        return synth

    def AudioDataStream(self, handle):
        stream = FakeAudioDataStream(handle)
        self.streams.append(stream)
        return stream

    # -- test-facing -------------------------------------------------------
    @property
    def config(self):
        """The single SpeechConfig a successful initialize() built."""
        assert len(self.configs) == 1, f"expected one SpeechConfig, got {len(self.configs)}"
        return self.configs[0]

    def reset_calls(self):
        """Forget everything the synthesizers were asked so far."""
        for synth in self.synthesizers:
            synth.reset_calls()
        self.streams.clear()

    def all_text(self):
        return [t for s in self.synthesizers for t in s.text_calls]

    def all_ssml(self):
        return [s for syn in self.synthesizers for s in syn.ssml_calls]

    def total_stops(self):
        return sum(s.stops for s in self.synthesizers)


# ---------------------------------------------------------------------------
# provider stand-ins, for the TTSEngine selection tests
# ---------------------------------------------------------------------------

class StubProvider:
    """Minimal TTSProvider-shaped object for tts_server selection tests."""

    def __init__(self, name="stub", available=True, init_result=True, init_error=None):
        self._name = name
        self._available = available
        self._init_result = init_result
        self._init_error = init_error
        self.initialize_calls = 0
        self.cleanup_calls = 0

    @property
    def name(self):
        return self._name

    @property
    def is_available(self):
        return self._available

    async def initialize(self):
        self.initialize_calls += 1
        if self._init_error is not None:
            raise self._init_error
        return self._init_result

    async def synthesize(self, text, voice=None, speed=1.0, language=None):
        return (np.zeros(10, dtype=np.float32), 24000)

    async def cleanup(self):
        self.cleanup_calls += 1


def exploding_provider_class(message="unrelated provider failed to construct"):
    """A provider class whose *constructor* raises.

    Models a provider whose `__init__` cannot parse its own environment. A
    fresh class per call, so no counter leaks between tests.
    """

    class Exploding:
        instantiations = 0

        def __init__(self, *args, **kwargs):
            type(self).instantiations += 1
            raise RuntimeError(message)

    return Exploding


def counting_provider_class(name, record, **kwargs):
    """A provider class that appends `name` to `record` when constructed."""

    def factory(*_args, **_kwargs):
        record.append(name)
        return StubProvider(name=name, **kwargs)

    return factory


# ---------------------------------------------------------------------------
# gRPC server stand-in, for serve()'s bootstrap path
# ---------------------------------------------------------------------------

class FakeGrpcServer:
    """A gRPC server that binds nothing and records what serve() did to it.

    Only the methods `serve()` and the generated
    `add_TextToSpeechServicer_to_server` actually call are implemented;
    anything else is an AttributeError, which is the honest answer. `calls`
    keeps them in order, so "the port was bound before start()" and "nothing at
    all happened" are both one assertion.
    """

    def __init__(self, thread_pool=None, options=None):
        self.thread_pool = thread_pool
        self.options = list(options or [])
        self.generic_handlers = []
        self.registered_services = []
        self.ports = []
        self.started = False
        self.waited = False
        self.calls = []

    # -- called by the generated add_TextToSpeechServicer_to_server ---------
    def add_generic_rpc_handlers(self, handlers):
        self.calls.append("add_generic_rpc_handlers")
        self.generic_handlers.extend(handlers)

    def add_registered_method_handlers(self, service_name, handlers):
        self.calls.append("add_registered_method_handlers")
        self.registered_services.append(service_name)

    # -- called by serve() -------------------------------------------------
    def add_insecure_port(self, address):
        self.calls.append("add_insecure_port")
        self.ports.append(address)
        return int(address.rsplit(":", 1)[1])

    async def start(self):
        self.calls.append("start")
        self.started = True

    async def wait_for_termination(self):
        # Returns immediately: the real one blocks until the process is
        # signalled, which a test cannot wait for.
        self.calls.append("wait_for_termination")
        self.waited = True


class FakeGrpcAio:
    """`grpc.aio`, reduced to the one factory serve() calls."""

    def __init__(self, servers):
        self._servers = servers

    def server(self, thread_pool=None, options=None):
        created = FakeGrpcServer(thread_pool=thread_pool, options=options)
        self._servers.append(created)
        return created


class FakeGrpcModule:
    """`grpc`, reduced to `grpc.aio.server`.

    Patched in as `tts_server.grpc`, so no global module is mutated and the
    generated tts_pb2_grpc keeps its own real `grpc` import. Every server
    serve() creates lands in `.servers`.
    """

    def __init__(self):
        self.servers = []
        self.aio = FakeGrpcAio(self.servers)
