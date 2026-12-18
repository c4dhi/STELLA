"""A participant already in the room when the agent joins must be heard.

LiveKit hands the agent an already-published mic while connect() is still
publishing the agent's own audio, before _connected is True. The reader used
to stop on its first frame there ("ended after 1 frames"), and the identity
stayed marked as tracked, so that person was never transcribed until they
reloaded the page (15 and 18 Dec 2026, ELIAS voice sessions).
"""

import asyncio
from types import SimpleNamespace

import pytest

from stella_agent_sdk.livekit.room import RoomManager


class _Data:
    def __init__(self, payload: bytes):
        self._payload = payload

    def tobytes(self) -> bytes:
        return self._payload


class _Stream:
    def __init__(self, frames: int):
        self._frames = frames

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for i in range(self._frames):
            frame = SimpleNamespace(data=_Data(bytes([i % 256]) * 4), sample_rate=48000, num_channels=1)
            yield SimpleNamespace(frame=frame)
            await asyncio.sleep(0)


def _drain(room: RoomManager) -> list:
    out = []
    while not room._audio_queue.empty():
        out.append(room._audio_queue.get_nowait())
    return out


@pytest.mark.asyncio
async def test_reader_started_before_connect_finishes_keeps_reading():
    room = RoomManager("ws://localhost:7880", "key", "secret")
    assert room._connected is False  # connect() still publishing the agent's audio

    await room._read_audio_stream("participant-early", _Stream(frames=5))

    assert len([c for c in _drain(room) if c]) == 5


@pytest.mark.asyncio
async def test_reader_stops_once_the_room_disconnects():
    room = RoomManager("ws://localhost:7880", "key", "secret")
    room._connected = True
    room._disconnecting = True

    await room._read_audio_stream("participant", _Stream(frames=5))

    assert not [c for c in _drain(room) if c]


@pytest.mark.asyncio
async def test_a_reader_that_ends_frees_the_identity_for_the_next_track():
    room = RoomManager("ws://localhost:7880", "key", "secret")
    stream = _Stream(frames=1)
    room._subscribed_tracks["participant"] = object()
    room._audio_streams["participant"] = stream

    await room._read_audio_stream("participant", stream)

    assert "participant" not in room._subscribed_tracks
    assert "participant" not in room._audio_streams
