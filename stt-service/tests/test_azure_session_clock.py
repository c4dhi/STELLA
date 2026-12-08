"""AzureSTTSession: a stepped wall clock must not move any timer.

The deadlines that wait on Azure or on the stream are differences of one
monotonic clock reading, and the gate runs on audio time. Neither is the wall
clock, which a host may step at any moment (NTP, a VM correcting its drift). A
step inside the flush budget would otherwise expire it before Azure's final
could land, and the turn would degrade to the latest partial with confidence
0.0; a step during a pause would end the utterance early.

``FakeClock.step_wall`` moves only the wall clock, as such a host does.

    cd stt-service && python -m pytest tests/test_azure_session_clock.py
"""

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)
from fakes import MS_PER_WINDOW, windows_after, windows_for  # noqa: E402

STEP_S = 1.37   # larger than every timer the session keeps


def _tick(session, clock):
    """One more silent window, 32 ms later."""
    clock.advance(MS_PER_WINDOW)
    return session.process_audio(fakes.silence_window().tobytes())


def test_a_wall_clock_step_does_not_expire_the_flush_budget(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)
    azure.partial("yes that is right")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"

    clock.step_wall(STEP_S)
    events = _tick(session, clock)

    assert [e for e in events if e.is_final] == []     # not degraded on the spot
    assert session.state == "FLUSHING"

    azure.final("Yes, that is right.", confidence=0.81)
    finals = [e for e in _tick(session, clock) if e.is_final]
    assert [(f.text, round(f.confidence, 2)) for f in finals] == [("Yes, that is right.", 0.81)]
    assert session.degraded_finals == 0


def test_a_wall_clock_step_does_not_end_a_pause_early(session, vad, clock, session_config):
    fakes.open_utterance(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_for(session_config["silence_duration_ms"]) - 2)
    assert session.state == "SPEAKING"

    clock.step_wall(STEP_S)
    fakes.drive(session, vad, clock, speech=False, windows=1)

    assert session.state == "SPEAKING"


def test_a_wall_clock_step_does_not_close_the_continuation_window(session, vad, clock,
                                                                  session_config):
    fakes.open_utterance(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_for(session_config["silence_duration_ms"]))
    assert session.state == "MAYBE_ENDING"

    clock.step_wall(STEP_S)
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_after(session_config["continuation_window_ms"]) - 2)

    assert session.state == "MAYBE_ENDING"


def test_a_wall_clock_step_is_not_mistaken_for_missing_audio(session, vad, clock):
    """The inactivity timeout exists for audio that stops arriving; a clock step
    while audio flows normally is not that."""
    fakes.open_utterance(session, vad, clock)

    clock.step_wall(2 * STEP_S)                 # beyond the 1500 ms timeout
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert session.state == "SPEAKING"


def test_event_timestamps_follow_the_wall_clock(session, vad, clock):
    clock.step_wall(5.0)
    events = fakes.drive(session, vad, clock, speech=True, windows=1)
    started = next(e for e in events if e.speech_started)
    assert started.timestamp_ms == int(clock.time() * 1000)
