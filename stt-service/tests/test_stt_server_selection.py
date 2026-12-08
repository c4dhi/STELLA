"""stt_server: provider selection, and what the stream does with a failure.

Three things are pinned here, and none is about transcription:

1. An unrecognised ``STT_PROVIDER`` is FATAL. Without that, a typo quietly runs
   the default engine and reports healthy, and the wrong thing gets debugged.
2. Only the SELECTED chain is constructed, and only its HEAD unguarded. Every
   provider's ``__init__`` parses that provider's own ``SHERPA_*`` /
   ``WHISPER_*`` / ``AZURE_STT_*`` environment, so building the tail eagerly lets one unparseable
   value in a fallback kill a service that could have served the provider that
   was configured.
3. ``StreamTranscribe`` ABORTS the RPC when ``process_audio`` raises. Returning
   instead ends the stream with StatusCode.OK, which the agent SDK reads as
   "the audio source ended": it resets its retry counter and reconnects
   forever, with the cause visible only in this service's log.

    cd stt-service && python -m pytest tests/test_stt_server_selection.py
"""

import asyncio
import sys
from pathlib import Path

import grpc
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import stt_pb2  # noqa: E402
import stt_server  # noqa: E402


# --------------------------------------------------------------------------
# configured_provider()
# --------------------------------------------------------------------------
@pytest.mark.parametrize("raw, expected", [
    (None, "sherpa"),
    ("", "sherpa"),
    ("   ", "sherpa"),
    ("whisper", "whisper"),
    ("Whisper", "whisper"),
    ("  whisper  ", "whisper"),
    ("azure", "azure"),
    # Some env-file parsers keep an inline comment as part of the value.
    ("whisper  # the GPU one", "whisper"),
    ("# only a comment", "sherpa"),
])
def test_configured_provider_normalisation(monkeypatch, raw, expected):
    if raw is None:
        monkeypatch.delenv("STT_PROVIDER", raising=False)
    else:
        monkeypatch.setenv("STT_PROVIDER", raw)
    assert stt_server.configured_provider() == expected


def test_the_known_providers_are_exactly_what_the_service_runs():
    assert set(stt_server.KNOWN_PROVIDERS) == {"sherpa", "whisper", "azure"}
    assert stt_server.DEFAULT_PROVIDER == "sherpa"


# --------------------------------------------------------------------------
# Engine selection
# --------------------------------------------------------------------------
class _FakeProvider:
    """Counts its own construction, so "was it built at all" is assertable."""

    built = None
    keep_warm = True

    def __init__(self, name, available=True, initializes=True):
        self._name = name
        self._available = available
        self._initializes = initializes
        self.keepalive_started = 0
        self.warmups = 0
        if self.built is not None:
            self.built.append(name)

    @property
    def name(self):
        return self._name

    @property
    def is_available(self):
        return self._available

    async def initialize(self):
        return self._initializes

    def create_session(self, session_id, participant_id):
        return None

    async def cleanup(self):
        return None

    def start_keepalive(self):
        self.keepalive_started += 1

    async def warmup(self, duration_ms=1000):
        self.warmups += 1
        return True

    def note_language(self, language):
        return None

    async def redecode(self, audio_data, language, sample_rate=16000):
        return None

    def get_capabilities(self):
        return {"model": self._name}


@pytest.fixture
def built(monkeypatch):
    """Replace all three providers; record which ones get constructed."""
    names = []
    monkeypatch.setattr(_FakeProvider, "built", names)
    for attr, name in (("AzureSTTProvider", "azure"),
                       ("SherpaProvider", "sherpa"),
                       ("WhisperProvider", "whisper")):
        monkeypatch.setattr(stt_server, attr,
                            lambda name=name: _FakeProvider(name))
    return names


def test_an_unknown_provider_is_fatal_before_anything_is_constructed(
    monkeypatch, built, capsys
):
    monkeypatch.setenv("STT_PROVIDER", "whispr")     # the typo that must not run
    engine = stt_server.STTEngine()

    with pytest.raises(SystemExit) as caught:
        asyncio.run(engine.initialize())

    assert caught.value.code == 1
    assert built == []                               # nothing was even built
    output = capsys.readouterr().out
    assert "unknown STT_PROVIDER='whispr'" in output
    assert "sherpa|whisper|azure" in output          # the valid values are named


def test_sherpa_is_the_default_and_keeps_its_fallback(monkeypatch, built):
    monkeypatch.delenv("STT_PROVIDER", raising=False)
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True

    assert engine.provider_name == "sherpa"
    assert engine.fallback_provider.name == "whisper"
    assert built == ["sherpa", "whisper"]
    assert engine.provider.keepalive_started == 1


def test_whisper_is_selected_with_sherpa_as_its_fallback(monkeypatch, built):
    monkeypatch.setenv("STT_PROVIDER", "whisper")
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True

    assert engine.provider_name == "whisper"
    assert engine.fallback_provider.name == "sherpa"
    assert built == ["whisper", "sherpa"]


def test_azure_runs_with_no_fallback(monkeypatch, built):
    """A rejected key has to surface as a failure, not as another engine
    answering in its place."""
    monkeypatch.setenv("STT_PROVIDER", "azure")
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True

    assert engine.provider_name == "azure"
    assert engine.fallback_provider is None
    assert built == ["azure"]                       # sherpa/whisper never built


# --------------------------------------------------------------------------
# keep_warm: the server keeps a provider warm only when it says so
# --------------------------------------------------------------------------
def _cold_provider(name):
    provider = _FakeProvider(name)
    provider.keep_warm = False
    return provider


def test_a_provider_not_kept_warm_gets_no_keepalive(monkeypatch):
    monkeypatch.setenv("STT_PROVIDER", "azure")
    monkeypatch.setattr(stt_server, "AzureSTTProvider", lambda: _cold_provider("azure"))
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True
    assert engine.provider.keepalive_started == 0


def test_warmup_succeeds_without_touching_a_provider_not_kept_warm(monkeypatch):
    """The agent's Warmup RPC must not cost a request, and must not report a
    failure either: the provider is ready as it is."""
    monkeypatch.setenv("STT_PROVIDER", "azure")
    monkeypatch.setattr(stt_server, "AzureSTTProvider", lambda: _cold_provider("azure"))
    engine = stt_server.STTEngine()
    asyncio.run(engine.initialize())

    result = asyncio.run(engine.warmup())

    assert result["success"] is True
    assert result["provider"] == "azure"
    assert result["message"].startswith("skipped")
    assert engine.provider.warmups == 0


def test_warmup_reaches_a_provider_kept_warm(monkeypatch, built):
    monkeypatch.delenv("STT_PROVIDER", raising=False)
    engine = stt_server.STTEngine()
    asyncio.run(engine.initialize())

    result = asyncio.run(engine.warmup())

    assert result["success"] is True
    assert engine.provider.warmups == 1


def test_providers_are_kept_warm_unless_they_opt_out():
    from providers.base import STTProvider

    assert STTProvider.keep_warm is True


def test_azure_failing_to_initialize_leaves_the_engine_dead(monkeypatch):
    # A missing key or region: initialize() answers False, and nothing else is
    # tried. serve() turns the dead engine into exit 1.
    monkeypatch.setenv("STT_PROVIDER", "azure")
    monkeypatch.setattr(stt_server, "AzureSTTProvider",
                        lambda: _FakeProvider("azure", initializes=False))
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is False
    assert engine.provider is None


def test_azure_without_its_sdk_leaves_the_engine_dead(monkeypatch):
    # An image built without --build-arg STT_PROVIDER=azure: the provider
    # reports itself unavailable, and no local engine steps in.
    monkeypatch.setenv("STT_PROVIDER", "azure")
    monkeypatch.setattr(stt_server, "AzureSTTProvider",
                        lambda: _FakeProvider("azure", available=False))
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is False
    assert engine.provider is None


def test_no_provider_initializing_leaves_the_engine_dead(monkeypatch):
    monkeypatch.setenv("STT_PROVIDER", "whisper")
    for attr, name in (("SherpaProvider", "sherpa"), ("WhisperProvider", "whisper")):
        monkeypatch.setattr(stt_server, attr,
                            lambda name=name: _FakeProvider(name, initializes=False))
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is False
    assert engine.provider is None
    assert engine.initialized is False


def test_serve_exits_1_when_the_engine_cannot_initialize(monkeypatch):
    """A service that cannot transcribe must not look like a clean shutdown."""
    monkeypatch.setenv("STT_PROVIDER", "sherpa")
    for attr, name in (("SherpaProvider", "sherpa"), ("WhisperProvider", "whisper")):
        monkeypatch.setattr(stt_server, attr,
                            lambda name=name: _FakeProvider(name, available=False))

    async def _serve():
        # SystemExit is carried out of the loop: raised inside a task, asyncio
        # also re-raises it into the event loop mid-teardown.
        try:
            await stt_server.serve()
        except SystemExit as exc:
            return exc.code
        return "served"

    assert asyncio.run(_serve()) == 1


# --------------------------------------------------------------------------
# Construction: the head is unguarded, the fallback is not
# --------------------------------------------------------------------------
def _exploding_provider(message):
    """A provider class whose *constructor* raises. Fresh class per call.

    Models the real failure: ``__init__`` runs ``float()``/``int()`` over that
    provider's own environment, so ``VAD_SILENCE_DURATION_MS=800ms`` raises
    before the provider is ever selected.
    """

    class _Exploding:
        instantiations = 0

        def __init__(self, *args, **kwargs):
            type(self).instantiations += 1
            raise ValueError(message)

    return _Exploding


@pytest.mark.parametrize("selected, broken_attr, broken_name, kept", [
    # whisper -> sherpa: a bad SHERPA_* must not kill a whisper service.
    ("whisper", "SherpaProvider", "sherpa", "whisper"),
    # sherpa -> whisper: and the mirror, which is the default configuration.
    ("sherpa", "WhisperProvider", "whisper", "sherpa"),
])
def test_a_fallback_that_cannot_be_constructed_is_not_fatal(
    monkeypatch, built, selected, broken_attr, broken_name, kept
):
    monkeypatch.setenv("STT_PROVIDER", selected)
    exploding = _exploding_provider(f"invalid literal for int(): '' ({broken_name})")
    monkeypatch.setattr(stt_server, broken_attr, exploding)
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True, (
        "a fallback that cannot be constructed must not take down a service "
        "that was asked for a provider it can serve")

    assert engine.provider_name == kept
    assert engine.fallback_provider is None
    assert engine.initialized is True
    assert exploding.instantiations == 1     # attempted, and swallowed
    assert built == [kept]


def test_azure_never_constructs_the_local_providers_at_all(monkeypatch, built):
    """The head of azure's chain is also its tail (no fallback), so a broken
    SHERPA_*/WHISPER_* value cannot even be reached."""
    monkeypatch.setenv("STT_PROVIDER", "azure")
    sherpa = _exploding_provider("bad SHERPA_*")
    whisper = _exploding_provider("bad WHISPER_*")
    monkeypatch.setattr(stt_server, "SherpaProvider", sherpa)
    monkeypatch.setattr(stt_server, "WhisperProvider", whisper)
    engine = stt_server.STTEngine()

    assert asyncio.run(engine.initialize()) is True

    assert engine.provider_name == "azure"
    assert sherpa.instantiations == 0
    assert whisper.instantiations == 0
    assert built == ["azure"]


@pytest.mark.parametrize("selected, attr", [
    ("azure", "AzureSTTProvider"),
    ("whisper", "WhisperProvider"),
    ("sherpa", "SherpaProvider"),
])
def test_the_selected_provider_failing_to_construct_is_still_fatal(
    monkeypatch, built, selected, attr
):
    """The mirror of the test above: the provider that was actually asked for
    keeps its own bad configuration fatal. The service must not come up
    pretending otherwise (the same rule as an unknown STT_PROVIDER)."""
    monkeypatch.setenv("STT_PROVIDER", selected)
    monkeypatch.setattr(stt_server, attr,
                        _exploding_provider("VAD_THRESHOLD='high' is not a float"))
    engine = stt_server.STTEngine()

    with pytest.raises(ValueError, match="VAD_THRESHOLD"):
        asyncio.run(engine.initialize())

    assert engine.provider is None
    assert engine.initialized is False


# --------------------------------------------------------------------------
# StreamTranscribe: a provider error must end the RPC
# --------------------------------------------------------------------------
class _AbortRecorded(RuntimeError):
    pass


class _Context:
    def __init__(self):
        self.aborted = None

    async def abort(self, code, details):
        self.aborted = (code, details)
        # The real grpc.aio context.abort raises to unwind the handler.
        raise _AbortRecorded(details)


class _Session:
    def __init__(self, raises=None, events=()):
        self.session_id = "s-1"
        self.raises = raises
        self.events = list(events)
        self.hints = []

    def process_audio(self, audio_data, sample_rate=16000):
        if self.raises is not None:
            raise self.raises
        return self.events

    def set_language_hint(self, language):
        self.hints.append(language)

    def finalize(self):
        return []

    def close(self):
        return None


def _engine_with(session):
    engine = stt_server.STTEngine()
    engine.provider = _FakeProvider("sherpa")
    engine.provider.create_session = lambda session_id, participant_id: session
    engine.provider_name = "sherpa"
    engine.initialized = True
    return engine


def _chunk(**kwargs):
    kwargs.setdefault("session_id", "s-1")
    kwargs.setdefault("participant_id", "p-1")
    kwargs.setdefault("audio_data", b"\x00\x00" * 512)
    return stt_pb2.AudioChunk(**kwargs)


def _stream(servicer, chunks, context):
    async def _requests():
        for chunk in chunks:
            yield chunk

    async def _run():
        events = []
        async for event in servicer.StreamTranscribe(_requests(), context):
            events.append(event)
        return events

    return asyncio.run(_run())


def test_a_provider_error_aborts_the_rpc_instead_of_ending_it_cleanly():
    session = _Session(raises=RuntimeError("recognition failed: 401"))
    servicer = stt_server.SpeechToTextServicer(_engine_with(session))
    context = _Context()

    with pytest.raises(_AbortRecorded):
        _stream(servicer, [_chunk()], context)

    code, details = context.aborted
    assert code == grpc.StatusCode.INTERNAL
    assert "401" in details              # the cause travels with the status


def test_a_healthy_stream_yields_its_events_and_does_not_abort():
    # The control case for the abort above.
    event = stt_pb2.TranscriptEvent(text="good morning", is_final=True)
    session = _Session(events=[event])
    servicer = stt_server.SpeechToTextServicer(_engine_with(session))
    context = _Context()

    events = _stream(servicer, [_chunk()], context)

    assert [e.text for e in events] == ["good morning"]
    assert context.aborted is None


def test_a_language_hint_is_forwarded_to_the_session():
    session = _Session()
    servicer = stt_server.SpeechToTextServicer(_engine_with(session))

    _stream(servicer, [_chunk(language="de"), _chunk()], _Context())

    # Forwarded on every chunk, the empty one included: a cleared pin must
    # reach the session.
    assert session.hints == ["de", ""]


def test_a_session_that_cannot_be_created_aborts():
    engine = _engine_with(None)
    servicer = stt_server.SpeechToTextServicer(engine)
    context = _Context()

    with pytest.raises(_AbortRecorded):
        _stream(servicer, [_chunk()], context)

    code, details = context.aborted
    assert code == grpc.StatusCode.INTERNAL
    assert "could not create a session" in details


def test_a_missing_provider_aborts():
    engine = stt_server.STTEngine()          # nothing initialized
    servicer = stt_server.SpeechToTextServicer(engine)
    context = _Context()

    with pytest.raises(_AbortRecorded):
        _stream(servicer, [_chunk()], context)

    assert context.aborted[0] == grpc.StatusCode.INTERNAL
