"""Shared wiring for the tts-service test suite.

Run the suite from `tts-service`, never together with stt-service's: both
services export a top-level `providers` package, so collecting both in one
pytest process lets whichever imported first win for the whole session. The
guard below turns that mistake into one line of output.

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
