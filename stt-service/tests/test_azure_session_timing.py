"""AzureSTTSession: the end-of-speech timing a final carries.

A final reports how its turn ended: the silence the gate waited through, how
long the user spoke, every pause the gate rescued, and how long the final step
took. For this provider that last step is the wait for Azure's final after
recognition was stopped. The session analytics read these fields.

The values are read off the gate when the flush begins. By the time the final
is built the gate may already be counting the next utterance, which wipes
them.

    cd stt-service && python -m pytest tests/test_azure_session_timing.py
"""

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)
from fakes import MS_PER_WINDOW, windows_after, windows_for  # noqa: E402


def _speak_then_fall_silent(session, vad, clock, speech_windows=4):
    fakes.drive(session, vad, clock, speech=True, windows=speech_windows)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"


def _final(events):
    finals = [e for e in events if e.is_final]
    assert len(finals) == 1
    return finals[0]


def test_a_final_reports_how_the_turn_ended(session, vad, clock, azure, session_config):
    speech_windows = 4
    _speak_then_fall_silent(session, vad, clock, speech_windows)

    azure.final("hello there")
    azure.stopped()
    final = _final(fakes.drive(session, vad, clock, speech=False, windows=1))

    # First voiced window to the start of the silence.
    assert final.speech_ms == speech_windows * MS_PER_WINDOW
    # The silence the gate waited through: until it called the speech ended,
    # then the continuation window.
    silent_windows = (windows_for(session_config["silence_duration_ms"])
                      + windows_after(session_config["continuation_window_ms"]))
    assert final.trailing_silence_ms == (silent_windows - 1) * MS_PER_WINDOW
    assert list(final.rescued_pauses) == []


def test_decode_ms_is_the_wait_for_azures_final(session, vad, clock, azure):
    _speak_then_fall_silent(session, vad, clock)

    fakes.drive(session, vad, clock, speech=False, windows=2)   # still waiting
    azure.final("hello there")
    azure.stopped()
    final = _final(fakes.drive(session, vad, clock, speech=False, windows=1))

    assert final.decode_ms == 3 * MS_PER_WINDOW


def test_a_degraded_final_reports_the_whole_budget_as_decode_ms(
    session, vad, clock, azure, session_config
):
    fakes.open_utterance(session, vad, clock)
    azure.partial("hello th")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)

    clock.advance(session_config["flush_budget_ms"] + 4)
    final = _final(session.process_audio(fakes.silence_window().tobytes()))

    assert final.text == "hello th"
    assert final.decode_ms == session_config["flush_budget_ms"] + 4
    assert final.HasField("trailing_silence_ms")
    assert final.HasField("speech_ms")


def test_a_rescued_pause_is_reported_with_its_measurements(session, vad, clock, azure,
                                                           session_config):
    fakes.open_utterance(session, vad, clock)
    pause_windows = windows_for(session_config["silence_duration_ms"]) + 1
    fakes.drive(session, vad, clock, speech=False, windows=pause_windows)
    assert session.state == "MAYBE_ENDING"
    fakes.drive(session, vad, clock, speech=True, windows=2)    # they carry on
    fakes.endpoint(session, vad, clock)

    azure.final("hello ... there")
    azure.stopped()
    final = _final(fakes.drive(session, vad, clock, speech=False, windows=1))

    assert len(final.rescued_pauses) == 1
    pause = final.rescued_pauses[0]
    assert pause.pause_ms == pause_windows * MS_PER_WINDOW
    assert pause.silence_threshold_ms == session_config["silence_duration_ms"]
    assert pause.continuation_window_ms == session_config["continuation_window_ms"]


def test_a_flush_that_speech_ends_still_reports_its_own_timing(session, vad, clock,
                                                               azure):
    """The voiced window that ends the flush also begins the next utterance,
    and beginning an utterance clears the gate's record of the last one."""
    fakes.open_utterance(session, vad, clock, windows=3)
    azure.partial("first turn")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)

    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    final = _final(events)
    assert final.text == "first turn"
    assert final.speech_ms == 4 * MS_PER_WINDOW       # the first utterance's
    assert final.trailing_silence_ms > 0
    assert final.decode_ms == MS_PER_WINDOW
    # ...and the new utterance is under way.
    assert [e.speech_started for e in events if not e.is_final] == [True]
    assert session.state == "SPEAKING"


def test_an_utterance_the_session_ends_itself_is_measured_live(session, vad, clock,
                                                               azure):
    """A hang-up ends the utterance before the gate does. The timing is then
    what the gate measures at that moment, not what it recorded at FINALIZE."""
    fakes.open_utterance(session, vad, clock, windows=5)
    azure.partial("hello there")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    session.flush_budget_ms = 0

    final = _final(session.finalize())

    assert final.speech_ms == 5 * MS_PER_WINDOW       # first voiced window to now
    assert final.trailing_silence_ms == 0             # still speaking
    assert session.state == "IDLE"


def test_boundary_events_and_partials_carry_no_timing(session, vad, clock, azure):
    events = fakes.open_utterance(session, vad, clock)
    azure.partial("hello")
    events += fakes.drive(session, vad, clock, speech=True, windows=1)

    assert events and not any(e.is_final for e in events)
    for event in events:
        assert not event.HasField("trailing_silence_ms")
        assert not event.HasField("decode_ms")
        assert not event.HasField("speech_ms")
