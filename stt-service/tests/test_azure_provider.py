"""AzureSTTProvider: configuration gating, SpeechConfig wiring, sessions.

``initialize()`` returning False is the whole failure model: no retry, no
fallback, no health probe. Anything it lets through is what the service runs
with for its lifetime, so every gate has a test here, and so does every
property of the SpeechConfig that a silent regression would turn into degraded
transcripts instead of an error: ``OutputFormat.Detailed`` above all (drop it
and NBest confidence becomes 0.0 forever, which the confidence floor then
discards as garbage).

    cd stt-service && python -m pytest tests/test_azure_provider.py
"""

import pytest

import fakes  # noqa: E402


def _build(azure_module, monkeypatch, **env):
    """An UN-initialized provider with exactly this environment."""
    for name, value in env.items():
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, str(value))
    return azure_module.AzureSTTProvider()


@pytest.fixture
def build(azure_module, provider_env, fake_vad_factory, monkeypatch):
    """Start from a known-good environment (``provider_env`` + a VAD that loads)
    and change exactly one thing, so a False can only mean that one thing. The
    control is the ``provider`` fixture, which asserts True.
    """
    def _make(**env):
        return _build(azure_module, monkeypatch, **env)
    return _make


# --------------------------------------------------------------------------
# initialize(): every way it must fail, and it must never raise
# --------------------------------------------------------------------------
def test_the_baseline_environment_initializes(build):
    """The control for every ``is False`` below: with nothing broken it is True,
    so each of those tests is failing for the one thing it changed."""
    provider = build()
    assert fakes.run(provider.initialize()) is True
    fakes.run(provider.cleanup())      # this one owns a real reaper thread


def test_initialize_returns_false_without_the_speech_sdk(build, azure_module,
                                                         monkeypatch, capsys):
    monkeypatch.setattr(azure_module, "AZURE_SPEECH_AVAILABLE", False)

    assert fakes.run(build().initialize()) is False
    # The image was built without the SDK; the message says how to get it.
    assert "--build-arg STT_PROVIDER=azure" in capsys.readouterr().out


@pytest.mark.parametrize("missing, named, not_named", [
    (dict(AZURE_SPEECH_KEY=""), "AZURE_SPEECH_KEY is not set", "AZURE_SPEECH_REGION"),
    (dict(AZURE_SPEECH_KEY=None), "AZURE_SPEECH_KEY is not set", "AZURE_SPEECH_REGION"),
    (dict(AZURE_SPEECH_REGION=""), "AZURE_SPEECH_REGION is not set", "AZURE_SPEECH_KEY"),
    (dict(AZURE_SPEECH_KEY="", AZURE_SPEECH_REGION=""),
     "AZURE_SPEECH_KEY and AZURE_SPEECH_REGION are not set", None),
])
def test_initialize_returns_false_and_names_a_missing_credential(
    build, capsys, missing, named, not_named
):
    """Key and region have no default. The message is the contract here: it
    has to say which of the two is missing."""
    provider = build(**missing)
    capsys.readouterr()                 # drop the constructor's own output

    assert fakes.run(provider.initialize()) is False

    out = capsys.readouterr().out
    assert named in out
    if not_named:
        assert not_named not in out
    assert provider.model_ready is False


def test_initialize_returns_false_on_an_invalid_profanity_setting(build):
    provider = build(AZURE_STT_PROFANITY="polite")
    assert fakes.run(provider.initialize()) is False


def test_initialize_returns_false_without_the_vad_model(build, azure_module,
                                                        monkeypatch):
    monkeypatch.setattr(azure_module, "find_vad_model", lambda: None)
    provider = build()

    assert fakes.run(provider.initialize()) is False
    assert provider.model_ready is False


def test_a_vad_that_cannot_load_fails_initialization_instead_of_degrading(
    build, azure_module, monkeypatch
):
    """Finding the file proves nothing; loading it is what proves it."""
    monkeypatch.setattr(azure_module, "create_vad",
                        fakes.make_vad_factory(construct_error=RuntimeError("bad onnx")))
    assert fakes.run(build().initialize()) is False


def test_initialize_never_raises_when_the_sdk_blows_up(build, azure_sdk, monkeypatch):
    def _explode(**kwargs):
        raise RuntimeError("SpeechConfig rejected the key")

    monkeypatch.setattr(azure_sdk.speechsdk, "SpeechConfig", _explode)

    assert fakes.run(build().initialize()) is False


@pytest.mark.parametrize("value, rule", [
    ("de-DE,en-US", "exactly one locale"),
    ("de", "not a full locale"),
    ("english", "not a full locale"),
])
def test_an_unusable_azure_stt_locale_stops_the_service(build, value, rule):
    """Raised by the constructor, which the engine does not guard for the
    selected provider: the service does not start, and the message names the
    rule that was broken."""
    with pytest.raises(ValueError, match=rule):
        build(AZURE_STT_LOCALE=value)


# --------------------------------------------------------------------------
# initialize(): what a successful one wires up
# --------------------------------------------------------------------------
def test_a_successful_initialize_configures_the_speech_config(provider, azure_sdk):
    config = azure_sdk.speechsdk.configs[-1]

    assert config.has_key is True
    assert config.region == "westeurope"
    # The config is shared by every session, so it names no language: each
    # recognizer is built for its own session's locale.
    assert config.speech_recognition_language is None
    # REQUIRED for NBest confidence; it is not the SDK default.
    assert config.output_format == azure_sdk.speechsdk.OutputFormat.Detailed
    assert config.profanity == azure_sdk.speechsdk.ProfanityOption.Raw
    assert provider.model_ready is True


def test_azure_segmentation_is_pushed_to_its_maximum_as_strings(provider, azure_sdk):
    """The gate is the only turn-taking authority: Azure must not endpoint on
    its own. The SDK only accepts these as strings."""
    properties = azure_sdk.speechsdk.configs[-1].properties
    ids = azure_sdk.speechsdk.PropertyId

    assert properties[ids.Speech_SegmentationSilenceTimeoutMs] == "5000"
    assert properties[ids.Speech_SegmentationMaximumTimeMs] == "70000"


def test_the_locale_map_can_be_replaced_wholesale(make_provider):
    provider = make_provider(AZURE_SPEECH_LOCALE_MAP="fr=fr-CH,de=de-CH")
    assert provider.locale_map == {"fr": "fr-CH", "de": "de-CH"}


@pytest.mark.parametrize("value, expected", [
    (None, ""),
    ("", ""),
    ("en-GB", "en-GB"),
    ("  de-CH ", "de-CH"),
])
def test_azure_stt_locale_is_nothing_or_one_locale(build, value, expected):
    assert build(AZURE_STT_LOCALE=value).fallback_locale == expected


def test_reinitializing_shuts_the_previous_reaper_down(provider):
    """One reaper per provider; a second one would leave a daemon thread and
    two consumers racing for the same FIFO ordering."""
    first = provider._reaper

    assert fakes.run(provider.initialize()) is True

    assert provider._reaper is not first
    assert first._thread.is_alive() is False


def test_cleanup_stops_the_reaper_and_makes_the_provider_unusable(provider):
    reaper = provider._reaper

    fakes.run(provider.cleanup())

    assert reaper._thread.is_alive() is False
    assert provider.model_ready is False
    assert provider.create_session("s", "p") is None


# --------------------------------------------------------------------------
# is_available
# --------------------------------------------------------------------------
def test_is_available_needs_both_the_sdk_and_the_vad_binding(build, azure_module,
                                                             monkeypatch):
    provider = build()
    assert provider.is_available is True

    monkeypatch.setattr(azure_module, "SHERPA_ONNX_AVAILABLE", False)
    assert provider.is_available is False

    monkeypatch.setattr(azure_module, "SHERPA_ONNX_AVAILABLE", True)
    monkeypatch.setattr(azure_module, "AZURE_SPEECH_AVAILABLE", False)
    assert provider.is_available is False


# --------------------------------------------------------------------------
# create_session: one VAD per session, built at the session's first audio
# --------------------------------------------------------------------------
def test_create_session_returns_none_before_initialize(build):
    assert build().create_session("s", "p") is None


def test_initialize_builds_one_probe_vad_and_throws_it_away(provider, fake_vad_factory):
    # Finding the file proves nothing, so the model is loaded once to prove it
    # parses, and then dropped.
    assert len(fake_vad_factory.registry.instances) == 1
    held = [name for name, value in vars(provider).items()
            if isinstance(value, fakes.ScriptedVAD)]
    assert held == []


def test_create_session_builds_no_vad(provider, fake_vad_factory, azure_sdk):
    """create_session runs on the service's event loop; loading a model there
    would stall every other stream. Nothing is sent to Azure either."""
    built_before = len(fake_vad_factory.registry.instances)

    session = provider.create_session("s", "p")

    assert session.vad_model is None
    assert len(fake_vad_factory.registry.instances) == built_before
    assert azure_sdk.speechsdk.recognizers == []
    session.close()


def test_each_session_gets_its_own_vad_at_its_first_audio(provider, clock,
                                                          fake_vad_factory):
    """``VadModel`` carries per-stream recurrent state, so sharing one between
    sessions mixes their audio."""
    sessions = [provider.create_session(f"s-{i}", f"p-{i}") for i in range(3)]

    for session in sessions:
        clock.advance(fakes.MS_PER_WINDOW)
        session.process_audio(fakes.silence_window().tobytes())

    vads = [s.vad_model for s in sessions]
    assert None not in vads
    assert len({id(v) for v in vads}) == 3
    for session in sessions:
        session.close()


def test_a_vad_that_cannot_be_built_fails_that_stream_not_the_service(
    provider, clock, azure_module, monkeypatch
):
    monkeypatch.setattr(azure_module, "create_vad",
                        fakes.make_vad_factory(construct_error=RuntimeError("no model")))
    session = provider.create_session("s", "p")
    clock.advance(fakes.MS_PER_WINDOW)

    with pytest.raises(RuntimeError, match="no model"):
        session.process_audio(fakes.silence_window().tobytes())

    assert provider.model_ready is True        # other sessions still work
    session.close()


def test_sessions_share_the_providers_reaper(provider):
    first = provider.create_session("s-1", "p-1")
    second = provider.create_session("s-2", "p-2")

    assert first._reaper is second._reaper is provider._reaper
    first.close()
    second.close()


# --------------------------------------------------------------------------
# create_session: the config it hands down
# --------------------------------------------------------------------------
def test_the_session_inherits_the_providers_azure_settings(make_provider):
    provider = make_provider(AZURE_STT_FLUSH_BUDGET_MS=250,
                             AZURE_STT_CONFIDENCE_FLOOR=0.4,
                             AZURE_SPEECH_LOCALE_MAP="de=de-CH,en=en-GB",
                             AZURE_STT_LOCALE="en-GB")
    session = provider.create_session("s", "p")

    assert session.flush_budget_ms == 250
    assert session.confidence_floor == 0.4
    assert session.locale_map == {"de": "de-CH", "en": "en-GB"}
    assert session.fallback_locale == "en-GB"
    session.close()


def test_the_session_inherits_the_turn_taking_settings(make_provider, clock,
                                                       fake_vad_factory):
    provider = make_provider(VAD_THRESHOLD=0.6, VAD_SILENCE_DURATION_MS=700,
                             VAD_CONTINUATION_WINDOW_MS=900,
                             VAD_MAX_ENDPOINTING_DELAY_MS=1500,
                             VAD_MAX_SPEECH_DURATION_MS=20000,
                             VAD_AUDIO_INACTIVITY_TIMEOUT_MS=1200,
                             VAD_RMS_THRESHOLD=0.02, BARGE_IN_MIN_SPEECH_MS=450)
    session = provider.create_session("s", "p")

    gate = session.gate.config
    assert gate.silence_duration_ms == 700
    assert gate.continuation_window_ms == 900
    assert gate.max_endpointing_delay_ms == 1500
    assert gate.barge_in_min_speech_ms == 450
    assert session.max_speech_duration_ms == 20000
    assert session.audio_inactivity_timeout_ms == 1200
    assert session.rms_threshold == 0.02

    clock.advance(fakes.MS_PER_WINDOW)
    session.process_audio(fakes.silence_window().tobytes())
    # ...and the model, built at the first audio, got the threshold too.
    assert fake_vad_factory.registry.calls[-1] == ("/fake/silero_vad.onnx", 0.6)
    session.close()


def test_a_ceiling_shorter_than_the_window_is_raised_to_it(make_provider):
    # The gate's own rule; the provider must hand the value through, not clamp
    # it differently.
    provider = make_provider(VAD_CONTINUATION_WINDOW_MS=1000,
                             VAD_MAX_ENDPOINTING_DELAY_MS=400)
    session = provider.create_session("s", "p")

    assert session.gate.config.max_endpointing_delay_ms == 1000
    session.close()


# --------------------------------------------------------------------------
# Nothing is sent to Azure outside a conversation
# --------------------------------------------------------------------------
def test_the_provider_overrides_none_of_the_keep_warm_hooks(azure_module):
    """Every request to Azure is billed, and there is no local model to keep
    warm. The base class's hooks do nothing, which is what this provider
    needs, so it brings no warm-up of its own."""
    from providers.base import STTProvider

    for name in ("warmup", "start_keepalive", "note_language", "redecode"):
        assert getattr(azure_module.AzureSTTProvider, name) is getattr(STTProvider, name)


def test_a_warmup_request_reaches_azure_with_nothing(provider, azure_sdk):
    assert fakes.run(provider.warmup(duration_ms=500)) is True
    provider.start_keepalive()
    provider.note_language("de")

    assert azure_sdk.speechsdk.recognizers == []
    assert azure_sdk.speech_audio.streams == []


def test_a_redecode_request_gets_no_text(provider, azure_sdk):
    # The agent then keeps the turn's original text.
    assert fakes.run(provider.redecode(b"\x00\x00" * 1600, "de")) is None
    assert azure_sdk.speechsdk.recognizers == []


# --------------------------------------------------------------------------
# Capabilities
# --------------------------------------------------------------------------
def test_capabilities_describe_the_configuration(make_provider):
    capabilities = make_provider(
        AZURE_SPEECH_LOCALE_MAP="de=de-CH,en=en-GB").get_capabilities()

    assert capabilities["supported_languages"] == ["de", "en"]
    assert capabilities["region"] == "westeurope"
    assert capabilities["supports_streaming"] is True
    assert capabilities["supports_gpu"] is False
    assert capabilities["model"] == "azure-speech"
    # One locale per session, declared or fallback: nothing is detected.
    assert capabilities["supports_auto_detect"] is False


def test_the_provider_name_is_azure(provider):
    assert provider.name == "azure"


# --------------------------------------------------------------------------
# The defaults in the code are the defaults in the documentation
# --------------------------------------------------------------------------
def test_the_code_defaults_match_env_example(azure_module, env_example, clean_env):
    """.env.example is the source of truth; the code must agree with it, or a
    deployment that relies on the documented value gets something else."""
    provider = azure_module.AzureSTTProvider()

    assert provider.flush_budget_ms == int(env_example["AZURE_STT_FLUSH_BUDGET_MS"])
    assert provider.confidence_floor == float(env_example["AZURE_STT_CONFIDENCE_FLOOR"])
    assert provider.profanity == env_example["AZURE_STT_PROFANITY"]
    assert provider.locale_map == azure_module._parse_locale_map(
        env_example["AZURE_SPEECH_LOCALE_MAP"])
    assert provider.fallback_locale == azure_module._parse_fallback_locale(
        env_example["AZURE_STT_LOCALE"])

    assert provider.vad_threshold == float(env_example["VAD_THRESHOLD"])
    assert provider.silence_duration_ms == int(env_example["VAD_SILENCE_DURATION_MS"])
    assert provider.continuation_window_ms == int(env_example["VAD_CONTINUATION_WINDOW_MS"])
    assert provider.max_endpointing_delay_ms == int(
        env_example["VAD_MAX_ENDPOINTING_DELAY_MS"])
    assert provider.max_speech_duration_ms == int(env_example["VAD_MAX_SPEECH_DURATION_MS"])
    assert provider.audio_inactivity_timeout_ms == int(
        env_example["VAD_AUDIO_INACTIVITY_TIMEOUT_MS"])
    assert provider.rms_threshold == float(env_example["VAD_RMS_THRESHOLD"])
    assert provider.barge_in_min_speech_ms == int(env_example["BARGE_IN_MIN_SPEECH_MS"])


def test_the_key_is_never_logged(build, capsys):
    """The provider prints its configuration at construction time and names
    what is missing at initialize()."""
    provider = build(AZURE_SPEECH_KEY="super-secret-key-value", AZURE_SPEECH_REGION="")
    fakes.run(provider.initialize())

    assert "super-secret-key-value" not in capsys.readouterr().out


# --------------------------------------------------------------------------
# An env file whose inline comments reach the process
# --------------------------------------------------------------------------
def test_settings_tolerate_an_inline_comment(build):
    """docker's own --env-file parser keeps `VALUE   # comment` whole, and
    .env.example comments its lines that way."""
    provider = build(
        AZURE_SPEECH_REGION="westeurope  # where the resource lives",
        AZURE_SPEECH_LOCALE_MAP="de=de-CH,en=en-GB   # regional variants",
        AZURE_STT_LOCALE="en-GB # for sessions without a language",
        AZURE_STT_PROFANITY="masked         # raw | masked | removed",
        AZURE_STT_FLUSH_BUDGET_MS="250   # ms",
        AZURE_STT_CONFIDENCE_FLOOR="0.4 # 0-1",
    )

    assert provider.region == "westeurope"
    assert provider.locale_map == {"de": "de-CH", "en": "en-GB"}
    assert provider.fallback_locale == "en-GB"
    assert provider.profanity == "masked"
    assert provider.flush_budget_ms == 250
    assert provider.confidence_floor == 0.4
    assert fakes.run(provider.initialize()) is True
    fakes.run(provider.cleanup())


def test_the_key_is_never_cut_at_a_hash(build):
    # The one value nothing may be taken out of.
    assert build(AZURE_SPEECH_KEY="abc#def  ").speech_key == "abc#def"


def test_env_example_works_when_its_comments_reach_the_process(
    azure_module, provider_env, fake_vad_factory
):
    """.env.example, line for line, the way `docker run --env-file` hands it
    over: nothing after the `=` is stripped. The provider has to come up on
    it, with the documented values."""
    import os
    import re

    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".env.example")
    if not os.path.isfile(path):
        pytest.skip(".env.example is not present (running outside the repo)")
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$", line.rstrip("\n"))
            if match and match.group(1).startswith(("AZURE_STT_", "AZURE_SPEECH_LOCALE", "VAD_",
                                                    "BARGE_IN_MIN_SPEECH_MS")):
                provider_env.setenv(match.group(1), match.group(2))

    provider = azure_module.AzureSTTProvider()

    assert fakes.run(provider.initialize()) is True
    assert provider.profanity == "raw"
    assert provider.flush_budget_ms == 300
    assert provider.confidence_floor == 0.30
    assert provider.fallback_locale == ""
    assert provider.locale_map == azure_module._parse_locale_map(azure_module.DEFAULT_LOCALE_MAP)
    assert provider.silence_duration_ms == 800
    fakes.run(provider.cleanup())


def test_azure_is_not_kept_warm(azure_module):
    """Every warm-up would be a billed request; the server must skip them."""
    assert azure_module.AzureSTTProvider.keep_warm is False
