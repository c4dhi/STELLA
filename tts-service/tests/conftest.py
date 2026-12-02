"""Shared wiring for the tts-service test suite.

Two tiers:

    pytest                                              # offline, no credentials
    pytest --azure-integration -m azure_integration -s  # the real Azure endpoint

The second needs AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in the environment,
and it is billed: a few dozen synthesised sentences per run.

Run the suite from `tts-service`, never together with stt-service's: both
services export a top-level `providers` package, so collecting both in one
pytest process lets whichever imported first win for the whole session. The
guard below turns that mistake into one line of output.

DETERMINISM RULES for the default tier of the Azure tests:
  * no network, no credentials, no Azure SDK import: the fakes in fakes.py are
    pure Python, and the suite passes with the real wheel uninstalled;
  * no time.sleep and no assertion on wall-clock duration. `fakes.ReadGate`
    blocks a fake read until a test opens it, which is how "the first chunk
    arrived before the rest of the audio existed" is asserted without timing
    anything;
  * every AZURE_* variable is removed before each of those tests, so a shell
    that has them exported gives the same results as a clean one.

`tts_pb2` and `tts_pb2_grpc` are not in the tree: the Dockerfile generates them
at image build time. They are generated here instead, once per run, and
imported before any test module is collected. The order matters:
`test_keepalive.py` installs placeholder modules under both names unless they
are already imported, and a placeholder would then shadow the real stubs for
every test that drives `tts_server.serve()`.
"""

import atexit
import os
import shutil
import sys
import tempfile
from dataclasses import dataclass

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.abspath(os.path.join(_HERE, "..", "src"))
_PROTO_DIR = os.path.abspath(os.path.join(_HERE, "..", "proto"))

_collision = sys.modules.get("providers")
if _collision is not None and not (getattr(_collision, "__file__", "") or "").startswith(_SRC):
    raise RuntimeError(
        "stt-service and tts-service both export a top-level `providers` package: "
        "run the two suites as separate pytest invocations "
        "(cd tts-service && python -m pytest)"
    )

# `../src` mirrors how the service runs; `tests/` itself makes `import fakes`
# explicit instead of relying on rootdir insertion.
sys.path.insert(0, _SRC)
sys.path.insert(0, _HERE)


def _generate_grpc_stubs() -> str:
    """Generate tts_pb2 / tts_pb2_grpc into a temp directory; return its path."""
    try:
        import grpc_tools
        from grpc_tools import protoc
    except ImportError as exc:  # pragma: no cover - depends on the environment
        # An error, not a skip: the tests behind these stubs pin behaviour that
        # must not regress silently, and a skipped run still exits 0.
        raise pytest.UsageError(
            "grpcio-tools is not installed, so tts_pb2 cannot be generated. "
            f"It is pinned in requirements.txt: pip install -r requirements.txt ({exc})"
        )

    out = tempfile.mkdtemp(prefix="tts_proto_")
    atexit.register(shutil.rmtree, out, ignore_errors=True)
    well_known = os.path.join(os.path.dirname(grpc_tools.__file__), "_proto")
    rc = protoc.main([
        "grpc_tools.protoc",
        f"-I{_PROTO_DIR}",
        f"-I{well_known}",
        f"--python_out={out}",
        f"--grpc_python_out={out}",
        os.path.join(_PROTO_DIR, "tts.proto"),
    ])
    if rc != 0:
        raise pytest.UsageError(f"protoc failed on {_PROTO_DIR}/tts.proto (exit {rc})")
    return out


sys.path.insert(0, _generate_grpc_stubs())

import tts_pb2  # noqa: E402,F401  (imported for the ordering described above)
import tts_pb2_grpc  # noqa: E402,F401


@pytest.fixture(scope="session")
def tts_server_module():
    """`src/tts_server.py`, imported against the generated stubs.

    Session-scoped: the module is imported once, and the tests monkeypatch its
    globals, which pytest reverts per test.
    """
    import tts_server

    return tts_server


@pytest.fixture
def set_env(monkeypatch):
    """Set (or, with None, unset) environment variables for one test."""

    def apply(**env):
        for key, value in env.items():
            if value is None:
                monkeypatch.delenv(key, raising=False)
            else:
                monkeypatch.setenv(key, str(value))

    return apply


# ---------------------------------------------------------------------------
# tiers
# ---------------------------------------------------------------------------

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


def pytest_collection_modifyitems(config, items):
    """Gate the integration tier behind its flag.

    A flag, not an environment variable: a shell that happens to have the
    credentials exported must not start billing on a plain `pytest`.
    """
    if config.getoption("--azure-integration"):
        return
    skip = pytest.mark.skip(reason="needs --azure-integration")
    for item in items:
        if "azure_integration" in item.keywords:
            item.add_marker(skip)


# ---------------------------------------------------------------------------
# credentials (integration tier only): from the environment, nowhere else
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class AzureCredentials:
    key: str
    region: str

    def __repr__(self):  # never let -vv or an assertion print the key
        masked = f"({len(self.key)} chars)" if self.key else "(empty)"
        return f"AzureCredentials(key={masked}, region={self.region!r})"


@pytest.fixture(scope="session")
def azure_credentials():
    key = (os.environ.get("AZURE_SPEECH_KEY") or "").strip()
    region = (os.environ.get("AZURE_SPEECH_REGION") or "").strip()
    # Fail, not skip. An opt-in tier that passes by skipping is a lie.
    if not key:
        pytest.fail("AZURE_SPEECH_KEY is not in the environment")
    if not region:
        pytest.fail("AZURE_SPEECH_REGION is not in the environment")
    return AzureCredentials(key=key, region=region)


# ---------------------------------------------------------------------------
# the Azure provider on the fake SDK
# ---------------------------------------------------------------------------

def _is_azure_module(request) -> bool:
    return request.module.__name__.rsplit(".", 1)[-1].startswith("test_azure")


@pytest.fixture(scope="session")
def azure_module():
    from providers import azure_provider

    return azure_provider


@pytest.fixture(autouse=True)
def azure_sdk(request, monkeypatch):
    """Install the fake SDK and a clean environment for the Azure tests.

    Autouse so none of them can accidentally reach the real SDK. It leaves
    every other test file alone, and is skipped for `azure_integration` tests,
    which want both the real wheel and the real environment.
    """
    if not _is_azure_module(request) or "azure_integration" in request.keywords:
        yield None
        return

    import fakes
    from providers import azure_provider

    for name in list(os.environ):
        if name.startswith("AZURE_"):
            monkeypatch.delenv(name, raising=False)

    sdk = fakes.FakeSpeechSDK()
    monkeypatch.setattr(azure_provider, "speechsdk", sdk)
    monkeypatch.setattr(azure_provider, "AZURE_SDK_AVAILABLE", True)
    yield sdk


@pytest.fixture
def make_provider(set_env, azure_module):
    """Construct an AzureTTSProvider with a minimal valid environment.

    Keyword arguments override or (with None) remove individual variables. The
    provider reads its settings in __init__ and its credentials in
    initialize(), so this is where a test's configuration has to be expressed.
    """

    def build(**env):
        settings = {
            "AZURE_SPEECH_KEY": "fake-key-not-a-secret",
            "AZURE_SPEECH_REGION": "westeurope",
        }
        settings.update(env)
        set_env(**settings)
        return azure_module.AzureTTSProvider()

    return build


@pytest.fixture
def initialized_provider(make_provider, azure_sdk):
    """A provider past initialize().

    Async, and awaited inside the test's own `fakes.run(...)`, because the
    pool's asyncio.Queue binds itself to whichever loop first awaits it while
    empty: initialising in one loop and synthesising in another would raise
    "bound to a different event loop" for reasons that have nothing to do with
    the code under test. One loop per test, always.

    The pool size defaults to 1 here to keep the arithmetic obvious; pass
    AZURE_TTS_MAX_CONCURRENCY to widen it.
    """

    async def build(**env):
        env.setdefault("AZURE_TTS_MAX_CONCURRENCY", "1")
        provider = make_provider(**env)
        assert await provider.initialize() is True
        azure_sdk.reset_calls()
        return provider

    return build
