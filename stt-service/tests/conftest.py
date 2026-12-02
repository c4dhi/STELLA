"""Shared wiring for the Azure tests of the stt-service suite.

Run the suite as its OWN pytest invocation:

    cd stt-service && python -m pytest

Never together with tts-service's: both services export a top-level
``providers`` package, so whichever is imported first wins for the whole
session. The guard below turns that mistake into one readable line.

Nothing here touches the other test files of this suite. The two autouse
fixtures act on ``test_azure_*`` modules only, and no provider is imported
while the suite is being collected: several of the other files install a
stand-in ``torch`` before they import the whisper provider, and an earlier
import from here would get in ahead of that.

DETERMINISM RULES for the default tier (everything without a marker):

* No network, no credentials, no Speech SDK, no sherpa-onnx.
* No ``time.sleep`` and no wall-clock assertions. ``azure_provider.time`` is
  replaced by a :class:`fakes.FakeClock`; every deadline that waits on Azure is
  a difference of that one number, and the gate runs on audio time, which
  ``fakes.drive`` keeps in step with it.
* Assert on returned ``TranscriptEvent`` fields, on ``session.state`` and on
  the counters the session keeps (``degraded_finals``, ``discarded_finals``,
  ``low_confidence_finals``, ``stale_events``, ``_dropped_partials``).
* No assertions on log text.
* Never hard-code a window count; derive it with ``fakes.windows_for()``.

Two opt-in tiers:

    python -m pytest --azure-integration -m azure_integration
    SILERO_VAD_CACHE_DIR=~/.cache/silero-vad python -m pytest -m needs_vad_model

The first calls the real Azure Speech endpoint and needs ``AZURE_SPEECH_KEY``
and ``AZURE_SPEECH_REGION`` in the environment. It is billed.
"""

import os
import re
import sys
from dataclasses import dataclass
from types import SimpleNamespace

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.abspath(os.path.join(_HERE, "..", "src"))
_ENV_EXAMPLE = os.path.abspath(os.path.join(_HERE, "..", "..", ".env.example"))

# Collision guard, before anything imports a provider.
_already = sys.modules.get("providers")
if _already is not None and not (getattr(_already, "__file__", "") or "").startswith(_SRC):
    raise RuntimeError(
        "stt-service and tts-service both export a top-level `providers` package: "
        "run the two suites as separate pytest invocations "
        "(cd stt-service && python -m pytest)"
    )

sys.path.insert(0, _SRC)
sys.path.insert(0, _HERE)   # so `import fakes` is explicit instead of magic

import fakes  # noqa: E402

# Small, explicit timings. Behaviour tests must not move when a production
# default moves; that the defaults match .env.example is its own single test in
# test_azure_provider.py.
SESSION_CONFIG = {
    "vad_threshold": 0.5,
    "silence_duration_ms": 160,
    "continuation_window_ms": 160,
    "max_endpointing_delay_ms": 2000,
    "max_speech_duration_ms": 30000,
    "audio_inactivity_timeout_ms": 1500,
    "rms_threshold": 0.008,
    "barge_in_min_speech_ms": 160,       # 5 voiced windows
    "locale_map": {"de": "de-DE", "en": "en-US"},
    # One fallback locale, so a session that declares no language can still be
    # driven. The language tests set their own.
    "fallback_locale": "en-US",
    "flush_budget_ms": 96,
    "confidence_floor": 0.30,
    "event_queue_max": 8,
}


def _is_azure_module(request) -> bool:
    return request.module.__name__.rsplit(".", 1)[-1].startswith("test_azure")


# --------------------------------------------------------------------------
# Tiers
# --------------------------------------------------------------------------
def pytest_addoption(parser):
    parser.addoption(
        "--azure-integration",
        action="store_true",
        default=False,
        help="run the tests that call the real Azure Speech endpoint "
             "(needs AZURE_SPEECH_KEY / AZURE_SPEECH_REGION; billed)",
    )


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "azure_integration: calls the real Azure Speech endpoint "
        "(needs credentials; opt in with --azure-integration)",
    )
    config.addinivalue_line(
        "markers",
        "needs_vad_model: needs sherpa-onnx and the Silero VAD model on disk "
        "(skipped where absent)",
    )


def pytest_collection_modifyitems(config, items):
    """Skip the opt-in tiers unless they were asked for / are runnable."""
    run_azure = config.getoption("--azure-integration")
    skip_azure = pytest.mark.skip(reason="needs --azure-integration (calls the real endpoint)")
    vad_checked = None
    for item in items:
        if "azure_integration" in item.keywords and not run_azure:
            item.add_marker(skip_azure)
        if "needs_vad_model" in item.keywords:
            if vad_checked is None:
                vad_checked = _vad_model_available()
            if not vad_checked[0]:
                item.add_marker(pytest.mark.skip(reason=vad_checked[1]))


def _vad_model_available():
    # Imported here, after collection: see the module docstring.
    from providers import azure_provider

    if not azure_provider.SHERPA_ONNX_AVAILABLE:
        return False, "sherpa-onnx is not installed"
    if not azure_provider.find_vad_model():
        return False, ("the Silero VAD model was not found: run download_silero_vad.py "
                       "(SILERO_VAD_MODEL_PATH / SILERO_VAD_CACHE_DIR select it)")
    return True, ""


# --------------------------------------------------------------------------
# Credentials (live tier only): from the environment, nowhere else
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class AzureCredentials:
    key: str
    region: str

    def __repr__(self) -> str:      # so a failure message can never leak it
        masked = f"({len(self.key)} chars)" if self.key else "(empty)"
        return f"AzureCredentials(key={masked}, region={self.region!r})"


@pytest.fixture(scope="session")
def azure_credentials():
    key = (os.environ.get("AZURE_SPEECH_KEY") or "").strip()
    region = (os.environ.get("AZURE_SPEECH_REGION") or "").strip()
    # FAIL, never skip: an opt-in tier that passes by skipping is a lie.
    if not key:
        pytest.fail("AZURE_SPEECH_KEY is not in the environment")
    if not region:
        pytest.fail("AZURE_SPEECH_REGION is not in the environment")
    return AzureCredentials(key=key, region=region)


def _read_env_file(path):
    """KEY=VALUE lines; an inline ``# comment`` and quotes are stripped."""
    values = {}
    if not os.path.isfile(path):
        return values
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            match = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
            if not match:
                continue
            value = re.sub(r"\s+#.*$", "", match.group(2).strip())
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            values[match.group(1)] = value
    return values


@pytest.fixture(scope="session")
def env_example():
    """``.env.example``: the documented source of truth for defaults.

    Skipped, not failed, when it is absent: the suite also runs inside the
    service image, which copies stt-service alone and has no repo around it.
    """
    values = _read_env_file(_ENV_EXAMPLE)
    if not values:
        pytest.skip(f"{_ENV_EXAMPLE} is not present (running outside the repo)")
    return values


# --------------------------------------------------------------------------
# The seam: the module globals azure_provider reaches the SDK through
# --------------------------------------------------------------------------
@pytest.fixture(scope="session")
def azure_module():
    from providers import azure_provider
    return azure_provider


@pytest.fixture(autouse=True)
def azure_sdk(request, monkeypatch):
    """Install the fake SDK + clock into ``azure_provider``'s own namespace.

    Function-scoped monkeypatch, never ``sys.modules`` injection: the latter is
    import-order sensitive and leaks across modules. The live tier gets
    nothing: it constructs the provider from the environment exactly as the
    service does.
    """
    if not _is_azure_module(request) or "azure_integration" in request.keywords:
        yield None
        return
    from providers import azure_provider

    sdk = fakes.speech_sdk()
    audio = fakes.speech_audio()
    clock = fakes.FakeClock()
    monkeypatch.setattr(azure_provider, "speechsdk", sdk)
    monkeypatch.setattr(azure_provider, "speech_audio", audio)
    monkeypatch.setattr(azure_provider, "AZURE_SPEECH_AVAILABLE", True)
    monkeypatch.setattr(azure_provider, "time", clock)
    yield SimpleNamespace(speechsdk=sdk, speech_audio=audio, clock=clock,
                          module=azure_provider)


@pytest.fixture(autouse=True)
def clean_env(request, monkeypatch):
    """Nothing in the default tier may depend on the developer's shell.

    Every variable the provider reads is removed first, so a shell that has
    them exported gives the same result as a clean one. The opt-in tiers are
    exempt: they are configured *by* the environment.
    """
    if not _is_azure_module(request):
        return
    if {"azure_integration", "needs_vad_model"} & set(request.keywords):
        return
    for name in list(os.environ):
        if (name.startswith(("AZURE_", "VAD_", "SILERO_VAD_", "STT_"))
                or name in ("BARGE_IN_MIN_SPEECH_MS",)):
            monkeypatch.delenv(name, raising=False)


@pytest.fixture
def clock(azure_sdk):
    return azure_sdk.clock


@pytest.fixture
def reaper():
    return fakes.InlineReaper()


@pytest.fixture
def vad():
    return fakes.ScriptedVAD(threshold=0.5)


@pytest.fixture
def session_config():
    return dict(SESSION_CONFIG)


@pytest.fixture
def make_session(azure_sdk, session_config):
    """Factory for AzureSTTSession, so a test can swap the VAD or the reaper."""
    from providers import azure_provider

    built = []

    def _make(vad=None, reaper=None, config=None, session_id="s-test",
              participant_id="p-test", speech_config=None, vad_factory=None):
        the_vad = vad if vad is not None else fakes.ScriptedVAD()
        made = azure_provider.AzureSTTSession(
            session_id=session_id,
            participant_id=participant_id,
            speech_config=speech_config or fakes.FakeSpeechConfig(
                subscription="x", region="westeurope"),
            vad_factory=vad_factory if vad_factory is not None else (lambda: the_vad),
            reaper=reaper if reaper is not None else fakes.InlineReaper(),
            config=dict(config if config is not None else session_config),
        )
        built.append(made)
        return made

    yield _make
    for made in built:
        made.close()


@pytest.fixture
def session(make_session, vad, reaper, session_config):
    """A live AzureSTTSession wired to the fakes. Closed on teardown."""
    return make_session(vad=vad, reaper=reaper, config=session_config)


@pytest.fixture
def recognizer(azure_sdk, session):
    """The recognizer ``session`` is using.

    The session builds it at its first utterance, so this resolves on use: it
    is the newest recognizer the fake SDK has handed out.
    """
    return fakes.Latest(azure_sdk.speechsdk.recognizers, "recognizer")


@pytest.fixture
def push_stream(azure_sdk, session):
    return fakes.Latest(azure_sdk.speech_audio.streams, "push stream")


@pytest.fixture
def azure(recognizer):
    """Fires SDK callbacks at ``session`` the way the SDK threads do."""
    return fakes.Bridge(recognizer)


# --------------------------------------------------------------------------
# Provider
# --------------------------------------------------------------------------
@pytest.fixture
def fake_vad_factory(azure_sdk, monkeypatch):
    """Replace how the provider finds and builds the VAD."""
    from providers import azure_provider

    factory = fakes.make_vad_factory()
    monkeypatch.setattr(azure_provider, "create_vad", factory)
    monkeypatch.setattr(azure_provider, "find_vad_model", lambda: "/fake/silero_vad.onnx")
    monkeypatch.setattr(azure_provider, "SHERPA_ONNX_AVAILABLE", True)
    return factory


@pytest.fixture
def provider_env(clean_env, monkeypatch):
    """The minimum a working AzureSTTProvider needs. Never a real key."""
    monkeypatch.setenv("AZURE_SPEECH_KEY", "fake-key-not-a-secret")
    monkeypatch.setenv("AZURE_SPEECH_REGION", "westeurope")
    return monkeypatch


@pytest.fixture
def make_provider(azure_sdk, fake_vad_factory, provider_env):
    """Factory returning an *initialized* AzureSTTProvider."""
    from providers import azure_provider

    built = []

    def _make(**env):
        for name, value in env.items():
            provider_env.setenv(name, str(value))
        made = azure_provider.AzureSTTProvider()
        assert fakes.run(made.initialize()) is True
        built.append(made)
        return made

    yield _make
    for made in built:
        fakes.run(made.cleanup())


@pytest.fixture
def provider(make_provider):
    return make_provider()
