"""TTSEngine provider selection, and serve()'s start-up contract.

Three behaviours are pinned here:

  1. An unknown TTS_PROVIDER is fatal, and fatal *before* any provider is
     constructed. It used to fall through to Piper: the service reported
     healthy and answered in the wrong voice.
  2. Only the selected chain is constructed. Every provider's `__init__` parses
     that provider's own environment, so building all of them ahead of the
     selection let a bad value in an unselected provider take the service down.
  3. serve() exits non-zero when the engine cannot initialize. It used to print
     "Server will start but synthesize requests will fail" and start anyway, so
     docker and kubernetes saw a container that was Up while every Synthesize
     aborted INTERNAL.

`tts_server` needs tts_pb2, which is generated at image build time; conftest
generates it for the test run.

    cd tts-service && python -m pytest tests/test_tts_server_selection.py
"""

import os

import numpy as np
import pytest

import fakes


@pytest.fixture
def engine(tts_server_module, monkeypatch, set_env):
    """A TTSEngine whose provider classes are all replaceable.

    Returns (module, install, record). `record` collects the name of every
    provider class that actually got constructed, in order, which is how the
    "nothing is built before the fatal check" assertions are made.
    """
    module = tts_server_module
    record = []
    # serve() reads both; a developer's shell must not change the results.
    set_env(TTS_PROVIDER=None, GRPC_PORT=None)

    def install(**overrides):
        for attr, name in (
            ("KokoroProvider", "kokoro"),
            ("PiperProvider", "piper"),
            ("ChatterBoxProvider", "chatterbox"),
            ("Qwen3Provider", "qwen3"),
            ("AzureTTSProvider", "azure"),
        ):
            replacement = overrides.get(
                attr, fakes.counting_provider_class(name, record))
            monkeypatch.setattr(module, attr, replacement)
        return module.TTSEngine()

    return module, install, record


# ---------------------------------------------------------------------------
# the configured value
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw, expected", [
    (None, "piper"),
    ("", "piper"),
    ("   ", "piper"),
    ("kokoro", "kokoro"),
    ("Kokoro", "kokoro"),
    ("  qwen3  ", "qwen3"),
    # Some env-file parsers keep an inline comment as part of the value.
    ("chatterbox  # the multilingual one", "chatterbox"),
    ("# only a comment", "piper"),
])
def test_configured_provider_normalisation(tts_server_module, set_env, raw, expected):
    set_env(TTS_PROVIDER=raw)
    assert tts_server_module.configured_provider() == expected


# ---------------------------------------------------------------------------
# an unknown provider is fatal
# ---------------------------------------------------------------------------

def test_unknown_provider_is_fatal_and_does_not_fall_through_to_piper(
        engine, set_env):
    module, install, record = engine
    set_env(TTS_PROVIDER="pipr")
    eng = install()

    with pytest.raises(ValueError) as excinfo:
        fakes.run(eng.initialize())

    message = str(excinfo.value)
    assert "TTS_PROVIDER='pipr'" in message
    assert "is not a known provider" in message
    assert "piper" in message  # the expected-values list
    assert record == [], "nothing may be constructed before the fatal check"
    assert eng.provider is None
    assert eng.provider_name == "none"
    assert eng.initialized is False


def test_an_unimplemented_provider_says_so_instead_of_unknown(engine, set_env):
    # elevenlabs has settings elsewhere in the project, but this service has no
    # implementation. "unknown" would send the operator hunting for a typo
    # that isn't there.
    module, install, record = engine
    set_env(TTS_PROVIDER="elevenlabs")
    eng = install()

    with pytest.raises(ValueError) as excinfo:
        fakes.run(eng.initialize())

    assert "has no provider implementation in this service" in str(excinfo.value)
    assert record == []


@pytest.mark.parametrize("value", ["none", "off", "pipe", "azur", "Piper2", "true"])
def test_every_other_bogus_value_is_fatal_too(engine, set_env, value):
    module, install, record = engine
    set_env(TTS_PROVIDER=value)
    eng = install()
    with pytest.raises(ValueError):
        fakes.run(eng.initialize())
    assert record == []


def test_the_implemented_list_is_exactly_what_the_service_supports(engine):
    module, _, _ = engine
    assert module.TTSEngine.IMPLEMENTED_PROVIDERS == (
        "piper", "kokoro", "chatterbox", "qwen3", "azure", "auto")
    assert module.TTSEngine.UNIMPLEMENTED_PROVIDERS == ("elevenlabs",)


# ---------------------------------------------------------------------------
# happy-path selection
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value,expected", [
    ("piper", "piper"),
    ("PIPER", "piper"),
    ("Azure", "azure"),
    ("kokoro", "kokoro"),
    ("chatterbox", "chatterbox"),
    ("qwen3", "qwen3"),
])
def test_the_configured_provider_wins(engine, set_env, value, expected):
    module, install, record = engine
    set_env(TTS_PROVIDER=value)
    eng = install()
    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == expected


@pytest.mark.parametrize("value", [None, ""])
def test_an_absent_or_empty_tts_provider_defaults_to_piper(engine, set_env, value):
    module, install, record = engine
    set_env(TTS_PROVIDER=value)
    eng = install()
    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "piper"


def test_auto_prefers_piper_and_keeps_kokoro_as_the_fallback(engine, set_env):
    module, install, record = engine
    set_env(TTS_PROVIDER="auto")
    eng = install()
    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "piper"
    assert eng.fallback_provider is not None
    assert eng.fallback_provider.name == "kokoro"


def test_a_provider_reporting_unavailable_leaves_the_engine_uninitialized(
        engine, set_env):
    # is_available False (the image was built for another engine) is not an
    # exception, so nothing propagates here. serve() turns the False into
    # SystemExit(1); that half is asserted further down.
    module, install, record = engine
    set_env(TTS_PROVIDER="kokoro")
    piper = fakes.StubProvider(name="piper")
    eng = install(KokoroProvider=lambda *a, **k: fakes.StubProvider(
                      name="kokoro", available=False),
                  PiperProvider=lambda *a, **k: piper)

    assert fakes.run(eng.initialize()) is False
    assert eng.provider is None
    assert eng.provider_name == "none"
    assert piper.initialize_calls == 0, "another engine must not step in"


# ---------------------------------------------------------------------------
# azure never degrades to a local provider
# ---------------------------------------------------------------------------

def test_azure_is_selected_alone_with_no_fallback(engine, set_env):
    module, install, record = engine
    set_env(TTS_PROVIDER="azure")
    piper = fakes.StubProvider(name="piper")
    eng = install(PiperProvider=lambda *a, **k: piper)

    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "azure"
    assert eng.fallback_provider is None
    assert piper.initialize_calls == 0, "a local engine must not stand in for Azure"
    assert record == ["azure"]


def test_an_azure_configuration_error_is_fatal_and_never_becomes_piper(engine, set_env):
    """The whole reason initialize() re-raises.

    A missing key or region raises out of AzureTTSProvider.initialize().
    Flattening that to `return False` would demote an operator error to
    "provider not available".
    """
    module, install, record = engine
    set_env(TTS_PROVIDER="azure")
    piper = fakes.StubProvider(name="piper")
    broken = fakes.StubProvider(
        name="azure", init_error=ValueError("AZURE_SPEECH_KEY is not set"))
    eng = install(AzureTTSProvider=lambda *a, **k: broken,
                  PiperProvider=lambda *a, **k: piper)

    with pytest.raises(ValueError, match="AZURE_SPEECH_KEY is not set"):
        fakes.run(eng.initialize())

    assert eng.provider is None
    assert eng.initialized is False
    assert piper.initialize_calls == 0


def test_azure_without_its_sdk_leaves_the_engine_uninitialized(engine, set_env):
    # An image built for another provider: is_available is False, which is not
    # an exception. No local engine steps in, and serve() exits 1 (below).
    module, install, record = engine
    set_env(TTS_PROVIDER="azure")
    piper = fakes.StubProvider(name="piper")
    eng = install(AzureTTSProvider=lambda *a, **k: fakes.StubProvider(
                      name="azure", available=False),
                  PiperProvider=lambda *a, **k: piper)

    assert fakes.run(eng.initialize()) is False
    assert eng.provider is None
    assert eng.provider_name == "none"
    assert piper.initialize_calls == 0


def test_a_broken_unselected_provider_does_not_crash_azure(engine, set_env):
    module, install, record = engine
    set_env(TTS_PROVIDER="azure")
    exploding = fakes.exploding_provider_class("no torch")
    eng = install(Qwen3Provider=exploding)

    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "azure"
    assert exploding.instantiations == 0
    assert record == ["azure"], "azure must not drag the local providers into memory"


# ---------------------------------------------------------------------------
# a broken *unselected* provider must not take the service down
# ---------------------------------------------------------------------------

def test_a_broken_unselected_provider_does_not_crash_the_service(engine, set_env):
    """With TTS_PROVIDER=piper, ChatterBox failing to construct costs nothing."""
    module, install, record = engine
    set_env(TTS_PROVIDER="piper")
    exploding = fakes.exploding_provider_class("chatterbox model dir missing")
    eng = install(ChatterBoxProvider=exploding)

    assert fakes.run(eng.initialize()) is True, (
        "an unselected provider that fails to construct must not be fatal")
    assert eng.provider_name == "piper"
    assert eng.initialized is True
    # The strongest form of the fix: it is never constructed at all.
    assert exploding.instantiations == 0
    assert record == ["piper"]


@pytest.mark.parametrize("value,expected_built", [
    ("piper", ["piper"]),
    ("kokoro", ["kokoro"]),
    ("chatterbox", ["chatterbox"]),
    ("qwen3", ["qwen3"]),
    ("azure", ["azure"]),
    ("auto", ["piper", "kokoro"]),
])
def test_only_the_selected_chain_is_ever_constructed(
        engine, set_env, value, expected_built):
    module, install, record = engine
    set_env(TTS_PROVIDER=value)
    eng = install()
    assert fakes.run(eng.initialize()) is True
    assert record == expected_built


def test_a_fallback_that_cannot_be_constructed_is_not_fatal(engine, set_env):
    # `auto` builds piper then kokoro; only the head is unguarded.
    module, install, record = engine
    set_env(TTS_PROVIDER="auto")
    exploding = fakes.exploding_provider_class("kokoro weights missing")
    eng = install(KokoroProvider=exploding)

    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "piper"
    assert eng.fallback_provider is None
    assert exploding.instantiations == 1, "the fallback was attempted, and swallowed"


def test_the_selected_provider_failing_to_construct_is_still_fatal(engine, set_env):
    # The mirror of the tests above: if the provider that was actually asked
    # for cannot even be built, the service must not come up pretending
    # otherwise.
    module, install, record = engine
    set_env(TTS_PROVIDER="kokoro")
    eng = install(KokoroProvider=fakes.exploding_provider_class("bad config"))

    with pytest.raises(RuntimeError, match="bad config"):
        fakes.run(eng.initialize())
    assert eng.initialized is False
    assert eng.provider is None


def test_the_selected_provider_raising_from_initialize_is_fatal(engine, set_env):
    # A raise out of initialize() reports a configuration the provider cannot
    # serve at all. It must reach the caller, not become "not available".
    module, install, record = engine
    set_env(TTS_PROVIDER="piper")
    broken = fakes.StubProvider(
        name="piper", init_error=ValueError("PIPER_VOICE names no installed voice"))
    eng = install(PiperProvider=lambda *a, **k: broken)

    with pytest.raises(ValueError, match="PIPER_VOICE"):
        fakes.run(eng.initialize())
    assert eng.initialized is False
    assert eng.provider is None


# ---------------------------------------------------------------------------
# fallback initialization is best-effort
# ---------------------------------------------------------------------------

def test_a_fallback_that_raises_is_not_fatal(engine, set_env):
    module, install, record = engine
    set_env(TTS_PROVIDER="auto")
    kokoro = fakes.StubProvider(name="kokoro", init_error=RuntimeError("no GPU"))
    eng = install(KokoroProvider=lambda *a, **k: kokoro)

    assert fakes.run(eng.initialize()) is True
    assert eng.provider_name == "piper"
    assert eng.fallback_provider is None


def test_engine_refuses_to_synthesize_before_initialize(engine, set_env):
    module, install, record = engine
    eng = install()
    with pytest.raises(RuntimeError, match="not initialized"):
        fakes.run(eng.synthesize("Good morning"))


# ---------------------------------------------------------------------------
# the streaming contract the agent sees over gRPC, through the Azure provider
# ---------------------------------------------------------------------------

@pytest.fixture
def azure_on_fake_sdk(tts_server_module, monkeypatch, set_env):
    """The real AzureTTSProvider behind the engine, on the fake Speech SDK."""
    from providers import azure_provider

    for name in [n for n in os.environ if n.startswith("AZURE_")]:
        monkeypatch.delenv(name, raising=False)
    sdk = fakes.FakeSpeechSDK()
    monkeypatch.setattr(azure_provider, "speechsdk", sdk)
    monkeypatch.setattr(azure_provider, "AZURE_SDK_AVAILABLE", True)
    set_env(TTS_PROVIDER="azure", AZURE_SPEECH_KEY="fake-key-not-a-secret",
            AZURE_SPEECH_REGION="westeurope", AZURE_TTS_MAX_CONCURRENCY="1")
    return sdk


def test_engine_stream_numbers_chunks_monotonically_and_flags_one_final(
        engine, azure_on_fake_sdk):
    """AudioChunk.chunk_index is what the agent orders frames by, and is_final
    is what ends the utterance, so both come from the real provider here and
    not from a stub."""
    module, install, record = engine
    azure_on_fake_sdk.default_payload = fakes.ramp_pcm(1200)  # 480 + 480 + 240
    eng = install(AzureTTSProvider=module.AzureTTSProvider)

    async def scenario():
        assert await eng.initialize() is True
        return [(len(data), is_final, index) async for data, is_final, index
                in eng.synthesize_stream("Good morning", chunk_size=480)]

    chunks = fakes.run(scenario())
    assert eng.provider_name == "azure"
    assert [index for _, _, index in chunks] == [0, 1, 2, 3]
    assert [is_final for _, is_final, _ in chunks] == [False, False, False, True]
    # bytes, not samples: 480 int16 samples is 960 bytes.
    assert [size for size, _, _ in chunks] == [960, 960, 480, 0]


def test_engine_synthesize_reports_24000_hz(engine, azure_on_fake_sdk):
    """AudioChunk has no sample-rate field, and the agent plays at 24000."""
    module, install, record = engine
    azure_on_fake_sdk.default_payload = fakes.ramp_pcm(24000)  # exactly one second
    eng = install(AzureTTSProvider=module.AzureTTSProvider)

    async def scenario():
        assert await eng.initialize() is True
        return await eng.synthesize("Good morning")

    audio_bytes, sample_rate, duration_ms = fakes.run(scenario())
    assert sample_rate == 24000
    assert len(audio_bytes) == 24000 * 2
    assert duration_ms == 1000
    # int16 round trip: float32 = n/32768 then *32767, so off by at most one.
    recovered = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.int32)
    expected = np.frombuffer(fakes.ramp_pcm(24000), dtype=np.int16).astype(np.int32)
    assert np.max(np.abs(recovered - expected)) <= 1


# ---------------------------------------------------------------------------
# serve(): a service that cannot synthesize must not stay up
# ---------------------------------------------------------------------------

@pytest.fixture
def fake_grpc(tts_server_module, monkeypatch, set_env):
    """serve()'s gRPC server, replaced so that no port is ever bound.

    Only `tts_server.grpc` is patched, so the generated tts_pb2_grpc keeps its
    own real import and the registration call is exercised for real. The
    keep-alive is switched off: these tests are about start-up, and its
    background task would outlive serve().
    """
    fake = fakes.FakeGrpcModule()
    monkeypatch.setattr(tts_server_module, "grpc", fake)
    set_env(STELLA_MODEL_KEEP_WARM="false")
    return fake


def test_serve_exits_1_when_the_provider_is_unavailable(engine, set_env, fake_grpc):
    """A provider reporting is_available=False is not an exception, so nothing
    propagates on its own: serve() has to turn the False into a non-zero exit."""
    module, install, record = engine
    set_env(TTS_PROVIDER="kokoro")
    install(KokoroProvider=lambda *a, **k: fakes.StubProvider(
        name="kokoro", available=False))

    with pytest.raises(SystemExit) as excinfo:
        fakes.run(module.serve())

    assert excinfo.value.code == 1, "exit 0 reads as a clean shutdown"
    server, = fake_grpc.servers
    assert server.calls == [], "nothing may be registered, bound or started"


def test_serve_exits_1_when_azure_was_not_built_into_the_image(engine, set_env, fake_grpc):
    module, install, record = engine
    set_env(TTS_PROVIDER="azure")
    install(AzureTTSProvider=lambda *a, **k: fakes.StubProvider(
        name="azure", available=False))

    with pytest.raises(SystemExit) as excinfo:
        fakes.run(module.serve())

    assert excinfo.value.code == 1
    server, = fake_grpc.servers
    assert server.calls == []


def test_serve_exits_1_when_the_provider_initializer_returns_false(engine, set_env, fake_grpc):
    # `initialize()` answering False (a missing model file, no ONNX runtime) is
    # not an exception either.
    module, install, record = engine
    set_env(TTS_PROVIDER="piper")
    install(PiperProvider=lambda *a, **k: fakes.StubProvider(
        name="piper", init_result=False))

    with pytest.raises(SystemExit) as excinfo:
        fakes.run(module.serve())

    assert excinfo.value.code == 1
    server, = fake_grpc.servers
    assert server.started is False


def test_serve_never_starts_a_server_for_an_unknown_provider(engine, set_env, fake_grpc):
    # A configuration error propagates instead of exiting, which asyncio.run
    # also turns into a non-zero exit, with the message in the traceback. What
    # matters here is the same as above: no port, no server.
    module, install, record = engine
    set_env(TTS_PROVIDER="pipr")
    install()

    with pytest.raises(ValueError, match="is not a known provider"):
        fakes.run(module.serve())

    server, = fake_grpc.servers
    assert server.calls == []
    assert record == []


@pytest.mark.parametrize("configured,expected_port", [
    (None, "[::]:50052"),   # the port the k8s Service and the agents target
    ("50999", "[::]:50999"),
])
def test_serve_binds_and_starts_once_the_engine_is_up(
        engine, set_env, fake_grpc, configured, expected_port):
    # The control case: without it, "serve() raises" would pass just as well
    # for a serve() that never starts anything at all.
    module, install, record = engine
    set_env(TTS_PROVIDER="piper", GRPC_PORT=configured)
    install()

    fakes.run(module.serve())

    server, = fake_grpc.servers
    assert server.ports == [expected_port]
    assert server.started is True
    assert server.waited is True, "serve() must block on the server, not return"
    # The servicer itself, not a stub: add_TextToSpeechServicer_to_server ran
    # for real. Asserted through the generic handler because the second,
    # `add_registered_method_handlers` call only exists in newer grpcio.
    assert len(server.generic_handlers) == 1
    assert (server.calls.index("add_generic_rpc_handlers")
            < server.calls.index("start")), "handlers are registered before start"


def test_serve_starts_the_keep_alive_once_the_engine_is_up(
        engine, set_env, fake_grpc, monkeypatch):
    # The fatal exit must not cost the keep-alive on the path that succeeds.
    module, install, record = engine
    set_env(TTS_PROVIDER="piper")
    install()
    started = []
    monkeypatch.setattr(module.TTSEngine, "start_keepalive",
                        lambda self: started.append(self.provider_name))

    fakes.run(module.serve())

    assert started == ["piper"]
