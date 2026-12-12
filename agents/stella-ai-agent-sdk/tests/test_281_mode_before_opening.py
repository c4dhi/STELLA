"""An agent that speaks first knows the participant's interface before its
first line (#281).

The screen's ``stella.interaction_mode`` announcement arrives about 1-2 s after
the agent joins, and can be lost before the agent listens (#205). An agent that
opens the conversation spoke its first line in that window. The session
participant now carries the mode as a LiveKit attribute from the moment it
joins, and the first spoken line waits briefly only when nothing says which
interface is on.
"""

import asyncio
import time

import pytest

from stella_agent_sdk.audio import pipeline as pipeline_module
from stella_agent_sdk.audio.pipeline import AudioPipeline
from stella_agent_sdk.livekit.room import RoomManager

ATTR = "stella.interaction_mode"


class FakeParticipant:
    def __init__(self, identity, attributes=None, name=None):
        self.identity = identity
        self.attributes = dict(attributes or {})
        self.name = name or identity


class FakeLiveKitRoom:
    def __init__(self):
        self.remote_participants = {}


class FakeRoom:
    """RoomManager stand-in with the participant-attributes slot."""

    audio_sample_rate = 48000
    current_audio_speaker = None
    queued_playout_ms = 0.0

    def __init__(self, participants=()):
        self.room = FakeLiveKitRoom()
        for p in participants:
            self.room.remote_participants[p.identity] = p
        self.attributes_handler = None
        self.captured = []

    def on_data_received(self, cb):
        pass

    def on_participant_attributes(self, cb):
        self.attributes_handler = cb

    # What RoomManager does on participant_connected / attributes_changed.
    def join(self, participant):
        self.room.remote_participants[participant.identity] = participant
        self.attributes_handler(participant.identity, dict(participant.attributes))

    def change(self, identity, **attributes):
        participant = self.room.remote_participants[identity]
        participant.attributes.update(attributes)
        self.attributes_handler(identity, dict(participant.attributes))

    async def publish_data(self, data, *a, **k):
        self.captured.append(data)

    def publish_data_ordered(self, data, *a, **k):
        self.captured.append(data)

    async def publish_audio(self, data):
        pass

    def flush_audio_queue(self):
        pass

    def clear_playout(self):
        pass

    def get_participant_name(self, identity):
        return identity

    def close_transcript_gate(self, *a, **k):
        pass


def make_pipeline(participants=()):
    room = FakeRoom(participants)
    pipe = AudioPipeline(room, stt_client=None, tts_client=None, session_id="s")
    pipe._tts = object()       # "connected": speak() goes as far as synthesis
    spoken = []

    async def fake_speak_sentence(text, *a, **k):
        spoken.append(text)

    pipe._speak_sentence = fake_speak_sentence
    return pipe, room, spoken


@pytest.fixture
def short_settle(monkeypatch):
    monkeypatch.setattr(pipeline_module, "MODE_SETTLE_TIMEOUT_S", 0.3)


@pytest.mark.asyncio
async def test_text_participant_already_in_the_room_is_text_before_any_line():
    # A wake, or a participant who joined while speech services connected.
    pipe, _, spoken = make_pipeline([FakeParticipant("participant-1", {ATTR: "text"})])
    assert pipe.interaction_mode == "text"
    await pipe.speak("Hello, and thank you for taking part.")
    assert spoken == []


@pytest.mark.asyncio
async def test_a_participant_joining_on_text_is_text_before_the_opening():
    pipe, room, spoken = make_pipeline()
    room.join(FakeParticipant("participant-1", {ATTR: "text"}))
    await pipe.speak("Hello, and thank you for taking part.")
    assert spoken == []


@pytest.mark.asyncio
async def test_a_voice_participant_hears_the_opening_without_waiting():
    pipe, room, spoken = make_pipeline()
    room.join(FakeParticipant("participant-1", {ATTR: "voice"}))
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == ["Hello."]
    assert time.monotonic() - start < 0.05


@pytest.mark.asyncio
async def test_picking_text_after_connecting_switches_the_agent(short_settle):
    # An unlocked invitation: joined on a voice face, then switched to Text.
    pipe, room, spoken = make_pipeline([FakeParticipant("participant-1", {ATTR: "voice"})])
    room.change("participant-1", **{ATTR: "text"})
    assert pipe.interaction_mode == "text"
    await pipe.speak("Next question.")
    assert spoken == []
    room.change("participant-1", **{ATTR: "voice"})
    await pipe.speak("Next question.")
    assert spoken == ["Next question."]


@pytest.mark.asyncio
async def test_an_organiser_never_sets_the_mode():
    # #205: one value for the whole agent; the session page must not flip it.
    pipe, room, spoken = make_pipeline()
    room.join(FakeParticipant("human", {ATTR: "text"}))
    assert pipe.interaction_mode == "voice"


@pytest.mark.asyncio
async def test_organiser_alone_is_not_held(short_settle):
    # The session page has no text interface and sets no attribute: no wait.
    pipe, _, spoken = make_pipeline([FakeParticipant("human")])
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == ["Hello."]
    assert time.monotonic() - start < 0.05


@pytest.mark.asyncio
async def test_an_older_page_holds_the_opening_until_its_announcement(short_settle):
    # A session participant whose page sets no attribute: the first line waits
    # for the announcement, which says text, so nothing is spoken.
    pipe, _, spoken = make_pipeline([FakeParticipant("participant-1")])

    async def announce():
        await asyncio.sleep(0.1)
        pipe.set_interaction_mode("text")   # what base.py does on stella.interaction_mode

    asyncio.create_task(announce())
    await pipe.speak("Hello.")
    assert spoken == []


@pytest.mark.asyncio
async def test_an_older_page_that_announces_voice_is_spoken_at_once_after_it(short_settle):
    pipe, _, spoken = make_pipeline([FakeParticipant("participant-1")])

    async def announce():
        await asyncio.sleep(0.05)
        pipe.set_interaction_mode("voice")

    asyncio.create_task(announce())
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == ["Hello."]
    assert time.monotonic() - start < 0.25


@pytest.mark.asyncio
async def test_no_report_at_all_speaks_after_the_timeout_and_waits_only_once(short_settle):
    pipe, _, spoken = make_pipeline([FakeParticipant("participant-1")])
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == ["Hello."]
    assert 0.25 < time.monotonic() - start < 1.0
    start = time.monotonic()
    await pipe.speak("Again.")
    assert time.monotonic() - start < 0.05


@pytest.mark.asyncio
async def test_spawn_time_mode_settles_it(short_settle):
    # #205's spawn flag (run.py step 5a) counts as knowing the mode.
    pipe, _, spoken = make_pipeline([FakeParticipant("participant-1")])
    pipe.set_interaction_mode("text")
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == []
    assert time.monotonic() - start < 0.05


@pytest.mark.asyncio
async def test_a_queued_first_sentence_is_not_synthesised_once_text_is_known(short_settle):
    # Agents that stream their opening through the sentence queue.
    pipe, _, _ = make_pipeline([FakeParticipant("participant-1")])
    synthesised = []
    pipe._begin_synthesis = lambda sentence, *a, **k: synthesised.append(sentence)

    async def announce():
        await asyncio.sleep(0.1)
        pipe.set_interaction_mode("text")

    asyncio.create_task(announce())
    pipe.enqueue_sentence("Hello, and thank you for taking part.")
    await pipe.flush_speech_queue()
    assert synthesised == []


def test_room_manager_reports_attributes_before_the_joined_callback():
    manager = RoomManager.__new__(RoomManager)
    manager._participant_names = {}
    order = []
    manager._on_participant_attributes = lambda identity, attrs: order.append(("attributes", identity, attrs))
    manager._on_participant_joined = lambda identity: order.append(("joined", identity))
    manager._on_participant_connected(FakeParticipant("participant-1", {ATTR: "text"}))
    assert order == [
        ("attributes", "participant-1", {ATTR: "text"}),
        ("joined", "participant-1"),
    ]


def test_room_manager_reports_an_attribute_change():
    manager = RoomManager.__new__(RoomManager)
    seen = []
    manager._on_participant_attributes = lambda identity, attrs: seen.append((identity, attrs))
    manager._on_participant_attributes_changed({ATTR: "text"}, FakeParticipant("participant-1", {ATTR: "text"}))
    assert seen == [("participant-1", {ATTR: "text"})]


@pytest.mark.asyncio
async def test_a_held_first_line_wakes_on_the_attribute_not_only_the_announcement(short_settle):
    # The participant joined without the attribute (it lands a moment later,
    # e.g. set by the page right after connecting): the hold ends on it.
    pipe, room, spoken = make_pipeline([FakeParticipant("participant-1")])

    async def attribute_lands():
        await asyncio.sleep(0.1)
        room.change("participant-1", **{ATTR: "text"})

    asyncio.create_task(attribute_lands())
    start = time.monotonic()
    await pipe.speak("Hello.")
    assert spoken == []
    assert time.monotonic() - start < 0.25
