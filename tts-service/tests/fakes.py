"""In-process stand-ins for the tts-service suite.

Everything `tts_server` touches outside its own module can be replaced from
here: the provider classes it selects from, and the gRPC server `serve()`
starts. This module is imported by the tests, not run directly.
"""

import asyncio
import os

import numpy as np

# Upper bound on one test's coroutine. Working code never reaches it; it exists
# so that a deadlock fails as a named test instead of hanging the run. Override
# with TTS_TEST_TIMEOUT when debugging under a breakpoint.
DEFAULT_SCENARIO_TIMEOUT = float(os.getenv("TTS_TEST_TIMEOUT", "60"))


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
