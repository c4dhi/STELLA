"""What StreamTranscribe does when the audio stream ends.

The agent ends its request stream when its audio source stops: a hang-up, or
the agent shutting down. An utterance still in progress at that moment used to
be dropped, because a session only ever emitted from ``process_audio``. The
servicer now calls two hooks on the session:

- ``finalize()`` once, after the last chunk of a stream that ended cleanly, and
  yields what it returns;
- ``close()`` once, on every exit, whether the stream ended, failed or was
  cancelled.

    cd stt-service && python -m pytest tests/test_stream_end.py
"""

import asyncio
import sys
import threading
from pathlib import Path

import grpc
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import stt_pb2  # noqa: E402
import stt_server  # noqa: E402
from providers.base import STTSession  # noqa: E402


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
    """Records the order of the calls the servicer makes."""

    def __init__(self, events=(), final=(), process_raises=None,
                 finalize_raises=None, close_raises=None):
        self.session_id = "s-1"
        self.events = list(events)
        self.final = list(final)
        self.process_raises = process_raises
        self.finalize_raises = finalize_raises
        self.close_raises = close_raises
        self.calls = []
        self.finalize_thread = None

    def set_language_hint(self, language):
        return None

    def process_audio(self, audio_data, sample_rate=16000):
        self.calls.append("process_audio")
        if self.process_raises is not None:
            raise self.process_raises
        return self.events

    def finalize(self):
        self.calls.append("finalize")
        self.finalize_thread = threading.current_thread()
        if self.finalize_raises is not None:
            raise self.finalize_raises
        return self.final

    def close(self):
        self.calls.append("close")
        if self.close_raises is not None:
            raise self.close_raises


class _Provider:
    def __init__(self, session):
        self.session = session

    def create_session(self, session_id, participant_id):
        return self.session

    def note_language(self, language):
        return None


def _servicer(session):
    engine = stt_server.STTEngine()
    engine.provider = _Provider(session)
    engine.provider_name = "fake"
    engine.initialized = True
    return stt_server.SpeechToTextServicer(engine)


def _chunk():
    return stt_pb2.AudioChunk(session_id="s-1", participant_id="p-1",
                              audio_data=b"\x00\x00" * 512)


def _stream(session, n_chunks=1, context=None):
    context = context or _Context()

    async def _requests():
        for _ in range(n_chunks):
            yield _chunk()

    async def _run():
        events = []
        async for event in _servicer(session).StreamTranscribe(_requests(), context):
            events.append(event)
        return events

    return asyncio.run(_run())


def _event(text, final=False):
    return stt_pb2.TranscriptEvent(text=text, is_final=final)


# --------------------------------------------------------------------------
# a stream that ends cleanly
# --------------------------------------------------------------------------
def test_the_end_of_the_stream_yields_what_finalize_returns():
    session = _Session(events=[_event("good")], final=[_event("good morning", final=True)])

    events = _stream(session, n_chunks=2)

    # The stream's own events first, then the utterance finalize() resolved.
    assert [(e.text, e.is_final) for e in events] == [
        ("good", False), ("good", False), ("good morning", True)]


def test_finalize_runs_once_after_the_last_chunk_and_close_once_after_it():
    session = _Session()

    _stream(session, n_chunks=3)

    assert session.calls == ["process_audio"] * 3 + ["finalize", "close"]


def test_a_session_with_nothing_open_ends_the_stream_without_an_event():
    session = _Session()

    assert _stream(session) == []
    assert session.calls == ["process_audio", "finalize", "close"]


def test_finalize_runs_off_the_event_loop():
    # A provider may have to wait for a decode or a remote result here; that
    # wait must not stall the other streams, which share one event loop.
    session = _Session()

    _stream(session)

    assert session.finalize_thread is not threading.main_thread()


def test_a_stream_without_a_single_chunk_touches_no_session():
    session = _Session()

    assert _stream(session, n_chunks=0) == []
    assert session.calls == []


# --------------------------------------------------------------------------
# a stream that fails
# --------------------------------------------------------------------------
def test_a_provider_error_closes_the_session_once_and_does_not_finalize():
    session = _Session(process_raises=RuntimeError("decode failed"))
    context = _Context()

    with pytest.raises(_AbortRecorded):
        _stream(session, context=context)

    assert context.aborted[0] == grpc.StatusCode.INTERNAL
    # No finalize(): the session is in an unknown state after the error.
    assert session.calls == ["process_audio", "close"]


def test_a_failing_finalize_aborts_the_rpc_and_still_closes():
    session = _Session(finalize_raises=RuntimeError("flush failed"))
    context = _Context()

    with pytest.raises(_AbortRecorded):
        _stream(session, context=context)

    code, details = context.aborted
    assert code == grpc.StatusCode.INTERNAL
    assert "flush failed" in details
    assert session.calls == ["process_audio", "finalize", "close"]


def test_a_failing_close_does_not_replace_the_streams_outcome(capsys):
    session = _Session(final=[_event("good morning", final=True)],
                       close_raises=RuntimeError("socket already gone"))

    events = _stream(session)

    assert [e.text for e in events] == ["good morning"]
    assert "Session close failed: socket already gone" in capsys.readouterr().out


def test_a_cancelled_stream_closes_the_session_without_finalizing():
    # A client that cancels the RPC does not end the request stream cleanly;
    # the handler is cancelled where it waits. close() still has to run.
    session = _Session()
    reached = asyncio.Event()

    async def _requests():
        yield _chunk()
        reached.set()
        await asyncio.Event().wait()          # never ends on its own

    async def _consume():
        async for _ in _servicer(session).StreamTranscribe(_requests(), _Context()):
            pass

    async def _run():
        task = asyncio.ensure_future(_consume())
        await reached.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(_run())

    assert session.calls == ["process_audio", "close"]


# --------------------------------------------------------------------------
# the base class
# --------------------------------------------------------------------------
class _MinimalSession(STTSession):
    def process_audio(self, audio_data, sample_rate=16000):
        return []

    def reset(self):
        return None


def test_the_hooks_default_to_doing_nothing():
    # Existing sessions keep working unchanged until they override the hooks.
    session = _MinimalSession()

    assert session.finalize() == []
    assert session.close() is None
