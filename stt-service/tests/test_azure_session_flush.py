"""AzureSTTSession: the flush. Budget, degrade, confidence floor, handover.

Azure is told never to endpoint, so its real final for an utterance only lands
after recognition has been stopped. The flush is the wait for it, and three
things can go wrong there:

* a budget that never resolves would wedge the turn;
* a barge-in during the flush could lose its onset and its ``speech_started``;
* the confidence floor could suppress a final whose partials had already
  driven the consumer, leaving the agent muted until its watchdog.

    cd stt-service && python -m pytest tests/test_azure_session_flush.py
"""

import fakes  # noqa: E402
from fakes import MS_PER_WINDOW, WINDOW  # noqa: E402


def _flush(session, vad, clock, partial=None, azure=None):
    """Open an utterance (optionally with a partial) and endpoint it."""
    events = fakes.open_utterance(session, vad, clock)
    if partial is not None:
        azure.partial(partial)
        events += fakes.drive(session, vad, clock, speech=True, windows=1)
    events += fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"
    return events


def _tick(session, clock, ms=MS_PER_WINDOW, speech=False):
    """One more window, purely to give the session a chance to drain."""
    clock.advance(ms)
    window = fakes.speech_window() if speech else fakes.silence_window()
    return session.process_audio(window.tobytes())


# --------------------------------------------------------------------------
# The happy path
# --------------------------------------------------------------------------
def test_final_within_budget_is_emitted_once_with_its_confidence(
    session, vad, clock, azure
):
    _flush(session, vad, clock, partial="Hello", azure=azure)

    azure.final("Hello this is a test", confidence=0.877)
    events = _tick(session, clock)

    assert len(events) == 1
    final = events[0]
    assert final.is_final is True
    assert final.text == "Hello this is a test"
    assert round(final.confidence, 4) == 0.877
    # One locale: the language is known, not detected, and says so with 1.0,
    # as a Whisper session pinned to a language does.
    assert final.detected_language == "en"
    assert final.language_confidence == 1.0
    assert session.state == "IDLE"
    assert session.degraded_finals == 0
    assert session.discarded_finals == 0
    assert session.low_confidence_finals == 0


def test_partials_carry_no_confidence_and_no_language(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)
    azure.partial("Hello this")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    partial = next(e for e in events if e.text)
    assert partial.is_final is False
    assert partial.confidence == 0.0
    assert partial.language_confidence == 0.0
    assert partial.detected_language == ""
    assert partial.text == "Hello this"


def test_no_audio_reaches_azure_while_flushing(session, vad, clock, push_stream):
    _flush(session, vad, clock)
    writes_before = len(push_stream.writes)

    fakes.drive(session, vad, clock, speech=False, windows=2)

    assert len(push_stream.writes) == writes_before


# --------------------------------------------------------------------------
# Degrading
# --------------------------------------------------------------------------
def test_budget_expiry_degrades_to_the_latest_partial(session, vad, clock, azure,
                                                      session_config):
    _flush(session, vad, clock, partial="Hello this is a test", azure=azure)

    clock.advance(session_config["flush_budget_ms"] + 1)
    events = session.process_audio(fakes.silence_window().tobytes())

    assert len(events) == 1
    assert events[0].is_final is True
    assert events[0].text == "Hello this is a test"
    assert events[0].confidence == 0.0        # there is no score to report
    assert session.degraded_finals == 1
    assert session.state == "IDLE"


def test_budget_expiry_with_nothing_to_degrade_to_emits_no_event(
    session, vad, clock, session_config
):
    _flush(session, vad, clock)

    clock.advance(session_config["flush_budget_ms"] + 1)
    events = session.process_audio(fakes.silence_window().tobytes())

    assert events == []
    assert session.degraded_finals == 0
    assert session.state == "IDLE"


def test_the_flush_does_not_deadlock_when_azure_never_answers(
    session, vad, clock, azure, session_config
):
    """The mandatory one: no final, no stop callback, no event: ever.

    The budget must still resolve the turn, and the session must still be able
    to run the NEXT utterance while the SDK's stop is unresolved.
    """
    _flush(session, vad, clock, partial="Did you sleep well", azure=azure)

    events = []
    for _ in range(fakes.windows_for(session_config["flush_budget_ms"])):
        events += fakes.drive(session, vad, clock, speech=False, windows=1)

    finals = [e for e in events if e.is_final]
    assert [e.text for e in finals] == ["Did you sleep well"]
    assert session.state == "IDLE"
    assert session._stop_pending is True       # Azure still owes us the stop

    # ... and the next turn still opens, buffering its audio behind that stop.
    resumed = fakes.open_utterance(session, vad, clock)
    assert [e.speech_started for e in resumed] == [True]
    assert session.state == "SPEAKING"
    assert session._start_queued is True


def test_a_nomatch_final_during_the_flush_takes_the_degrade_path(
    session, vad, clock, azure
):
    _flush(session, vad, clock, partial="Hello", azure=azure)

    azure.nomatch()
    events = _tick(session, clock)

    assert [e.text for e in events] == ["Hello"]
    assert session.degraded_finals == 1


def test_a_stopped_event_resolves_the_flush_before_the_budget(session, vad, clock, azure):
    _flush(session, vad, clock, partial="Hello", azure=azure)

    azure.stopped()                     # EndOfStream, then session_stopped
    events = _tick(session, clock)

    assert len(events) == 1             # resolved once, not twice
    assert events[0].text == "Hello"
    assert session.degraded_finals == 1
    assert session.state == "IDLE"


def test_final_before_stopped_wins_over_the_degrade(session, vad, clock, azure):
    _flush(session, vad, clock, partial="Hello", azure=azure)

    azure.final("Hello this is a test", confidence=0.9)
    azure.stopped()
    events = _tick(session, clock)

    assert [e.text for e in events] == ["Hello this is a test"]
    assert session.degraded_finals == 0


def test_stopped_before_final_degrades_and_ignores_the_late_final(
    session, vad, clock, azure
):
    _flush(session, vad, clock, partial="Hello", azure=azure)

    azure.stopped()
    azure.final("Hello this is a test", confidence=0.9)
    events = _tick(session, clock)

    assert [e.text for e in events] == ["Hello"]     # the degrade already won
    assert session.degraded_finals == 1
    assert session.stale_events == 1                # the final came too late


# --------------------------------------------------------------------------
# Confidence floor: the D7 asymmetry, most likely thing to be
# "simplified" away later.
# --------------------------------------------------------------------------
def test_confidence_floor_discards_the_whole_utterance_when_no_partial_escaped(
    session, vad, clock, azure
):
    _flush(session, vad, clock)                     # no partial was ever emitted
    assert session._partials_emitted is False

    azure.final("Grmbl", confidence=0.05)
    events = _tick(session, clock)

    assert events == []                             # nothing reaches the consumer
    assert session.discarded_finals == 1
    assert session.low_confidence_finals == 0
    assert session.state == "IDLE"


def test_a_discarded_utterance_never_emitted_a_partial_either(session, vad, clock, azure):
    """The floor must not leave partials dangling: it can only discard an
    utterance the consumer has not been told about.

    This is the invariant behind the shipped bug: suppressing only the FINAL
    left the agent SDK mid-barge-in on partials that were never resolved.
    """
    all_events = _flush(session, vad, clock)
    azure.final("Grmbl", confidence=0.05)
    all_events += _tick(session, clock)

    emitted_text = [e for e in all_events if e.text]
    assert emitted_text == []
    assert session.discarded_finals == 1


def test_confidence_floor_emits_the_final_when_partials_already_reached_the_consumer(
    session, vad, clock, azure
):
    _flush(session, vad, clock, partial="Grmbl", azure=azure)
    assert session._partials_emitted is True

    azure.final("Grmbl", confidence=0.05)
    events = _tick(session, clock)

    # Emitting is strictly better than a turn that never resolves.
    assert [e.text for e in events] == ["Grmbl"]
    assert events[0].is_final is True
    assert round(events[0].confidence, 4) == 0.05   # the real score rides along
    assert session.low_confidence_finals == 1
    assert session.discarded_finals == 0


def test_a_final_at_the_floor_is_a_normal_final(session, vad, clock, azure,
                                                session_config):
    _flush(session, vad, clock)

    azure.final("gerade so", confidence=session_config["confidence_floor"])
    events = _tick(session, clock)

    assert [e.text for e in events] == ["gerade so"]
    assert session.discarded_finals == 0
    assert session.low_confidence_finals == 0


def test_the_floor_never_applies_to_a_degraded_final(session, vad, clock, azure,
                                                     session_config):
    """A degraded final has no score at all, so 0.0 must not be compared."""
    _flush(session, vad, clock, partial="Hello", azure=azure)

    clock.advance(session_config["flush_budget_ms"] + 1)
    events = session.process_audio(fakes.silence_window().tobytes())

    assert [e.text for e in events] == ["Hello"]
    assert session.discarded_finals == 0


# --------------------------------------------------------------------------
# Azure endpointing on its own, mid-utterance
# --------------------------------------------------------------------------
def test_a_self_endpointed_segment_is_reported_as_a_partial_and_folded_in(
    session, vad, clock, azure
):
    fakes.open_utterance(session, vad, clock)

    azure.final("Good morning", confidence=0.9)      # Azure endpointed itself
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert len(events) == 1
    assert events[0].is_final is False               # NOT authoritative
    assert events[0].text == "Good morning"
    assert session.state == "SPEAKING"

    azure.partial("how are you")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)
    assert events[0].text == "Good morning how are you"

    fakes.endpoint(session, vad, clock)
    azure.final("how are you", confidence=0.9)
    events = _tick(session, clock)
    assert [e.text for e in events] == ["Good morning how are you"]


def test_an_empty_final_outside_a_flush_is_ignored(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)

    azure.nomatch()
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert events == []
    assert session.state == "SPEAKING"


# --------------------------------------------------------------------------
# Handover: barge-in during the flush (MEASURED 959 ms late -> 1 ms)
# --------------------------------------------------------------------------
def test_speech_during_a_flush_emits_the_final_then_speech_started_in_one_call(
    session, vad, clock, azure
):
    """The mandatory barge-in case: a second burst mid-stream must not wait
    out the flush budget before ``speech_started`` fires."""
    _flush(session, vad, clock, partial="Hello this is a test", azure=azure)

    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert len(events) == 2
    assert events[0].is_final is True and events[0].text == "Hello this is a test"
    assert events[1].speech_started is True and events[1].text == ""
    assert events[0].transcript_id != events[1].transcript_id
    assert session.state == "SPEAKING"


def test_handover_feeds_the_window_to_the_vad_exactly_once(session, vad, clock):
    """Feeding one window through the model twice corrupts its state."""
    _flush(session, vad, clock)
    calls_before = vad.calls

    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert vad.calls - calls_before == 1


def test_the_rms_gate_runs_before_the_vad_during_the_flush_too(
        session, vad, clock, azure_module):
    """During a flush the energy gate decides whether a window is a barge-in.

    Without it every quiet window goes to the VAD, and a single false positive
    on room noise ends the flush early: the turn is degraded to its latest
    partial and a ``speech_started`` fires that no one spoke.
    """
    assert fakes.rms_of(fakes.quiet_window()) < session.rms_threshold
    _flush(session, vad, clock)
    calls_before = vad.calls
    pre_roll_before = len(session._pre_roll)

    # speech=True: if the VAD were consulted at all it would say yes.
    events = fakes.drive(session, vad, clock, speech=True, windows=2,
                         amp=fakes.QUIET_AMP)

    assert vad.calls == calls_before          # short-circuited, never consulted
    assert events == []                       # no early degrade, no speech_started
    assert session.state == "FLUSHING"
    # ...and the quiet audio is still kept as pre-roll for the next utterance,
    # subject to the same cap.
    assert len(session._pre_roll) == min(pre_roll_before + 2 * WINDOW,
                                         azure_module._PRE_ROLL_SAMPLES)
    assert session._pre_roll[-WINDOW:].tolist() == fakes.quiet_window().tolist()


def test_handover_keeps_the_pre_roll_and_does_not_reset_the_vad(
    session, vad, clock, push_stream, azure, session_config
):
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False, windows=1)   # heard during the flush
    pre_roll_samples = len(session._pre_roll)
    assert pre_roll_samples > 0
    resets_before = vad.resets
    writes_before = len(push_stream.writes)

    fakes.drive(session, vad, clock, speech=True, windows=1)
    azure.stopped()                                  # lets the queued start run
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert vad.resets == resets_before               # mid-onset: state must live
    written = push_stream.writes[writes_before:]
    assert sum(len(w) for w in written) // 2 >= pre_roll_samples
    assert len(session._pre_roll) == 0


def test_the_handover_window_itself_is_not_double_counted_as_pre_roll(
    session, vad, clock
):
    """The window that ends the flush opens the new utterance. It must reach
    Azure once: also keeping it as pre-roll would put a duplicated 32 ms at the
    head of the new utterance's audio."""
    _flush(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False, windows=1)   # heard during the flush
    pre_roll = len(session._pre_roll)

    fakes.drive(session, vad, clock, speech=True, windows=1)

    # The stop of the previous run is still landing, so the audio is held.
    assert session._pending_write_samples == pre_roll + WINDOW


def test_zero_flush_budget_degrades_on_the_very_next_window(session, vad, clock, azure):
    session.flush_budget_ms = 0
    _flush(session, vad, clock, partial="Hello", azure=azure)

    events = _tick(session, clock)

    assert [e.text for e in events] == ["Hello"]
    assert session.degraded_finals == 1


# --------------------------------------------------------------------------
# finalize(): the audio stream ended (a hang-up, the agent shutting down)
# --------------------------------------------------------------------------
def test_finalize_while_speaking_flushes_and_degrades_in_one_call(
    session, vad, clock, azure
):
    fakes.open_utterance(session, vad, clock)
    azure.partial("Did you sleep well")
    fakes.drive(session, vad, clock, speech=True, windows=1)

    events = session.finalize()

    assert [e.text for e in events] == ["Did you sleep well"]
    assert events[0].is_final is True
    assert session.state == "IDLE"
    assert session.degraded_finals == 1


def test_finalize_prefers_a_final_that_already_arrived(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)
    azure.partial("Did you")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    azure.final("Did you sleep well", confidence=0.9)

    events = session.finalize()

    assert [e.text for e in events][-1] == "Did you sleep well"
    assert events[-1].is_final is True


def test_finalize_when_nothing_is_open_emits_nothing(session, vad, clock):
    assert session.finalize() == []
    assert session.state == "IDLE"


def test_finalize_after_close_returns_nothing(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)
    azure.partial("Hello")
    fakes.drive(session, vad, clock, speech=True, windows=1)

    session.close()

    assert session.finalize() == []


def test_finalize_waits_for_azures_final_inside_the_budget(
    session, vad, clock, azure, recognizer
):
    """finalize() runs off the event loop, so it can afford to wait: a hang-up
    in mid-sentence gets Azure's real final, not the partial it had so far."""
    import threading

    fakes.open_utterance(session, vad, clock)
    azure.partial("Did you")
    fakes.drive(session, vad, clock, speech=True, windows=1)

    stop = recognizer.stop_continuous_recognition_async

    def _stop_then_answer():
        # What Azure does: the final for the run lands a moment after the stop.
        def _answer():
            azure.final("Did you sleep well", confidence=0.9)
            azure.stopped()
        threading.Timer(0.01, _answer).start()
        return stop()

    recognizer.stop_continuous_recognition_async = _stop_then_answer
    session.flush_budget_ms = 5000          # never reached: the final ends the wait

    events = session.finalize()

    assert [(e.text, e.is_final) for e in events] == [("Did you sleep well", True)]
    assert round(events[0].confidence, 2) == 0.9
    assert session.degraded_finals == 0
    assert session.state == "IDLE"


def test_finalize_gives_up_after_the_budget_and_degrades(session, vad, clock, azure):
    # The clock stands still here, as it would for a wedged host: the wait
    # itself is what bounds finalize(), not a clock reading.
    fakes.open_utterance(session, vad, clock)
    azure.partial("Did you")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    session.flush_budget_ms = 20

    events = session.finalize()

    assert [(e.text, e.is_final) for e in events] == [("Did you", True)]
    assert events[0].confidence == 0.0
    assert session.degraded_finals == 1


def test_finalize_raises_an_azure_error_instead_of_swallowing_it(
    session, vad, clock, azure, azure_module
):
    import pytest

    fakes.open_utterance(session, vad, clock)
    azure.error("401", "Invalid subscription key")

    with pytest.raises(azure_module.AzureSTTError, match="401"):
        session.finalize()
