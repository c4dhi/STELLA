"""AzureSTTSession: the IDLE / SPEAKING / MAYBE_ENDING part of the turn.

Everything here is the turn-taking contract that the VAD and the shared gate
own, not Azure: when ``speech_started`` fires, when the turn moves between
states, what reaches Azure's push stream and when. The flush and the SDK
bridge have their own modules.

    cd stt-service && python -m pytest tests/test_azure_session_vad.py
"""

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)
from fakes import MS_PER_WINDOW, WINDOW, windows_after, windows_for  # noqa: E402


# --------------------------------------------------------------------------
# IDLE -> SPEAKING
# --------------------------------------------------------------------------
def test_idle_to_speaking_emits_exactly_one_speech_started(session, vad, clock):
    events = fakes.drive(session, vad, clock, speech=True, windows=4)

    started = [e for e in events if e.speech_started]
    assert len(started) == 1
    assert session.state == "SPEAKING"


def test_speech_started_carries_a_fresh_transcript_id_and_no_text(session, vad, clock):
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    started = events[0]
    assert started.speech_started is True
    assert started.is_final is False
    assert started.text == ""
    assert started.transcript_id.startswith("azure_")
    assert started.participant_id == "p-test"
    assert started.detected_language == ""     # only a final names the language


def test_speech_started_starts_recognition_once(session, vad, clock, recognizer):
    fakes.drive(session, vad, clock, speech=True, windows=5)
    assert recognizer.calls.count("start") == 1


def test_pre_roll_is_written_to_azure_before_the_first_speech_window(
    session, vad, clock, push_stream, azure_sdk
):
    # Loud, VAD-rejected audio before the onset becomes the pre-roll.
    pre_windows = 4
    fakes.drive(session, vad, clock, speech=False, windows=pre_windows)
    # Nothing goes to Azure while IDLE: there is not even a recognizer yet.
    assert azure_sdk.speech_audio.streams == []
    assert azure_sdk.speechsdk.recognizers == []

    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert len(push_stream.writes) == 2
    assert len(push_stream.writes[0]) // 2 == pre_windows * WINDOW   # pre-roll first
    assert len(push_stream.writes[1]) // 2 == WINDOW                 # then the onset


def test_pre_roll_is_capped(session, vad, clock, push_stream, azure_module):
    cap = azure_module._PRE_ROLL_SAMPLES
    fakes.drive(session, vad, clock, speech=False, windows=3 * cap // WINDOW)
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert len(push_stream.writes[0]) // 2 == cap


# --------------------------------------------------------------------------
# SPEAKING <-> MAYBE_ENDING
# --------------------------------------------------------------------------
def test_speaking_to_maybe_ending_after_silence_duration_ms(session, vad, clock,
                                                            session_config):
    fakes.open_utterance(session, vad, clock)
    silence = windows_for(session_config["silence_duration_ms"])

    fakes.drive(session, vad, clock, speech=False, windows=silence - 1)
    assert session.state == "SPEAKING"          # not yet

    fakes.drive(session, vad, clock, speech=False, windows=1)
    assert session.state == "MAYBE_ENDING"


def test_maybe_ending_back_to_speaking_keeps_the_transcript_id(session, vad, clock,
                                                               session_config):
    started = fakes.open_utterance(session, vad, clock)[0]
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_for(session_config["silence_duration_ms"]))
    assert session.state == "MAYBE_ENDING"

    resumed = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert session.state == "SPEAKING"
    assert session.transcript_id == started.transcript_id
    # Continuing a turn is not a new turn (same transcript_id), but the
    # speaking bracket re-opens: the agent un-ducked on speech_ended and ducks
    # again on this second speech_started.
    assert [e.transcript_id for e in resumed if e.speech_started] == [started.transcript_id]
    assert session.pending_final_time is None


def test_maybe_ending_to_flushing_issues_exactly_one_stop(session, vad, clock,
                                                          session_config, recognizer):
    fakes.open_utterance(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_for(session_config["silence_duration_ms"]))

    # The window that entered MAYBE_ENDING already stamped pending_final_time.
    continuation = windows_after(session_config["continuation_window_ms"])
    fakes.drive(session, vad, clock, speech=False, windows=continuation - 1)
    assert session.state == "MAYBE_ENDING"

    fakes.drive(session, vad, clock, speech=False, windows=1)
    assert session.state == "FLUSHING"
    assert recognizer.calls.count("stop") == 1


def test_a_blip_is_flushed_and_azure_decides_whether_it_was_speech(
    session, vad, clock, azure, recognizer
):
    # One voiced window is enough to open an utterance. There is no minimum
    # length on this side: the audio went to Azure, so Azure's answer decides.
    events = fakes.open_utterance(session, vad, clock, windows=1)
    events += fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"

    azure.nomatch()
    azure.stopped()
    events += fakes.drive(session, vad, clock, speech=False, windows=1)

    assert session.state == "IDLE"
    assert [e for e in events if e.is_final] == []
    assert session.transcript_id is None
    assert session.degraded_finals == 0
    assert recognizer.calls == ["start", "stop"]


# --------------------------------------------------------------------------
# Safety timeouts
# --------------------------------------------------------------------------
def _talk_past_the_length_limit(session, vad, clock, azure):
    """Unbroken speech until the safety limit ends the turn. It is measured in
    audio time and checked before a chunk is fed, hence the extra window."""
    session.max_speech_duration_ms = 4 * MS_PER_WINDOW
    first = fakes.open_utterance(session, vad, clock, windows=1)[0]
    azure.partial("a very long turn")
    events = fakes.drive(session, vad, clock, speech=True,
                         windows=windows_after(session.max_speech_duration_ms) + 1)
    return first, events


def test_max_speech_duration_ends_the_turn_and_holds_the_audio_back(
    session, vad, clock, azure, recognizer
):
    """The speaker has not stopped. Speech during a flush normally ends it at
    once; here that would cost every long turn Azure's final. So the audio is
    held back until the flush is over."""
    first, events = _talk_past_the_length_limit(session, vad, clock, azure)

    assert recognizer.calls.count("stop") == 1
    assert session.state == "FLUSHING"
    assert [e for e in events if e.is_final] == []          # not degraded on the spot
    assert [e for e in events if e.speech_started] == []    # no new utterance yet
    assert len(session._held) == 1                          # the window that arrived since


def test_the_long_turn_gets_azures_final_and_the_speech_carries_on(
    session, vad, clock, azure, recognizer, push_stream
):
    first, _ = _talk_past_the_length_limit(session, vad, clock, azure)
    fakes.drive(session, vad, clock, speech=True, windows=2)     # still talking
    held = len(session._held)
    written_before = push_stream.total_samples

    azure.final("a very long turn indeed", confidence=0.9)
    azure.stopped()
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    finals = [e for e in events if e.is_final]
    assert [(f.text, round(f.confidence, 2), f.transcript_id) for f in finals] == [
        ("a very long turn indeed", 0.9, first.transcript_id)]
    assert session.degraded_finals == 0
    # ...and the same call opens the next utterance, with everything held back.
    restarted = [e for e in events if e.speech_started]
    assert len(restarted) == 1
    assert restarted[0].transcript_id != first.transcript_id
    assert session.state == "SPEAKING"
    assert session._held == []
    assert push_stream.total_samples - written_before == (held + 1) * WINDOW


def test_a_forced_flush_still_degrades_when_its_budget_runs_out(
    session, vad, clock, azure, session_config
):
    first, _ = _talk_past_the_length_limit(session, vad, clock, azure)

    clock.advance(session_config["flush_budget_ms"] + 1)
    events = session.process_audio(fakes.speech_window().tobytes())

    finals = [e for e in events if e.is_final]
    assert [(f.text, f.confidence) for f in finals] == [("a very long turn", 0.0)]
    assert session.degraded_finals == 1
    assert [e.speech_started for e in events if not e.is_final] == [True]
    assert session.state == "SPEAKING"
    assert session._held == []


def test_audio_inactivity_timeout_forces_a_flush(session, vad, clock, recognizer):
    session.audio_inactivity_timeout_ms = 100
    fakes.open_utterance(session, vad, clock)

    # No audio for 200 ms, then one more chunk: the gap is what ends the turn.
    # Audio time cannot notice a gap, which is why this runs on the clock.
    clock.advance(200)
    vad.default = False
    events = session.process_audio(fakes.silence_window().tobytes())

    assert session.state == "FLUSHING"
    assert recognizer.calls.count("stop") == 1
    assert events == []


def test_a_stream_that_stalls_in_maybe_ending_is_ended_by_the_inactivity_timeout(
    session, vad, clock, session_config
):
    fakes.open_utterance(session, vad, clock)
    fakes.drive(session, vad, clock, speech=False,
                windows=windows_for(session_config["silence_duration_ms"]))
    assert session.state == "MAYBE_ENDING"

    clock.advance(session_config["audio_inactivity_timeout_ms"] + 1)
    session.process_audio(fakes.silence_window().tobytes())

    assert session.state == "FLUSHING"


def test_a_gap_while_idle_ends_nothing(session, vad, clock):
    fakes.drive(session, vad, clock, speech=False, windows=2)
    clock.advance(10_000)

    assert fakes.drive(session, vad, clock, speech=False, windows=1) == []
    assert session.state == "IDLE"


# --------------------------------------------------------------------------
# The RMS gate runs BEFORE the VAD
# --------------------------------------------------------------------------
def test_rms_gate_rejects_a_quiet_window_without_consulting_the_vad(session, vad, clock):
    assert fakes.rms_of(fakes.quiet_window()) < session.rms_threshold

    events = fakes.drive(session, vad, clock, speech=True, windows=4,
                         amp=fakes.QUIET_AMP)

    assert vad.calls == 0        # short-circuited: the VAD never saw it
    assert events == []
    assert session.state == "IDLE"


def test_a_loud_window_the_vad_rejects_is_treated_as_silence(session, vad, clock):
    assert fakes.rms_of(fakes.speech_window()) >= session.rms_threshold

    events = fakes.drive(session, vad, clock, speech=False, windows=4)

    assert vad.calls == 4        # the VAD was consulted and said no
    assert events == []
    assert session.state == "IDLE"


def test_quiet_audio_still_advances_the_silence_timer_while_speaking(
    session, vad, clock, session_config
):
    fakes.open_utterance(session, vad, clock)
    before = vad.calls

    fakes.drive(session, vad, clock, speech=True, amp=fakes.QUIET_AMP,
                windows=windows_for(session_config["silence_duration_ms"]))

    assert vad.calls == before                  # still gated out
    assert session.state == "MAYBE_ENDING"      # but it counts as silence


# --------------------------------------------------------------------------
# Sample-rate and buffering mechanics
# --------------------------------------------------------------------------
def test_48khz_input_is_resampled_to_the_same_window_count(session, vad, clock):
    fakes.drive(session, vad, clock, speech=True, windows=1, sample_rate=48000)
    assert vad.calls == 1
    assert session.state == "SPEAKING"


def test_a_chunk_that_is_not_a_whole_number_of_windows_keeps_the_remainder(
    session, vad, clock
):
    clock.advance(MS_PER_WINDOW)
    session.process_audio(fakes.tone(WINDOW + 100).tobytes())

    assert vad.calls == 1
    assert len(session._window_buffer) == 100


def test_an_empty_chunk_is_a_no_op(session, vad, clock):
    clock.advance(MS_PER_WINDOW)
    assert session.process_audio(b"") == []
    assert vad.calls == 0
    assert session.state == "IDLE"


# --------------------------------------------------------------------------
# Deferred start: speech that arrives while a stop is still in flight
# --------------------------------------------------------------------------
def _flushing_with_the_stop_still_in_flight(session, vad, clock):
    """Reach FLUSHING without letting the SDK's `stopped` event land."""
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"
    assert session._stop_pending is True


def test_speech_during_a_pending_stop_is_buffered_not_dropped(
    session, vad, clock, push_stream
):
    _flushing_with_the_stop_still_in_flight(session, vad, clock)
    writes_before = len(push_stream.writes)

    fakes.drive(session, vad, clock, speech=True, windows=1)   # handover onset

    assert session.state == "SPEAKING"
    assert session._start_queued is True
    assert session._recognition_running is False
    assert len(push_stream.writes) == writes_before      # nothing to Azure yet
    assert session._pending_write_samples > 0


def test_buffered_audio_is_written_in_order_once_the_stop_lands(
    session, vad, clock, push_stream, azure, recognizer
):
    _flushing_with_the_stop_still_in_flight(session, vad, clock)
    fakes.drive(session, vad, clock, speech=True, windows=1)
    pending = [w.tobytes() for w in session._pending_writes]
    writes_before = len(push_stream.writes)

    azure.stopped()
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert recognizer.calls.count("start") == 2
    assert push_stream.writes[writes_before:writes_before + len(pending)] == pending
    assert session._pending_writes == []


def test_pending_writes_drop_the_oldest_past_the_limit(
    session, vad, clock, azure_module, monkeypatch
):
    _flushing_with_the_stop_still_in_flight(session, vad, clock)
    fakes.drive(session, vad, clock, speech=True, windows=1)
    monkeypatch.setattr(azure_module, "_MAX_PENDING_SAMPLES", 2 * WINDOW)

    fakes.drive(session, vad, clock, speech=True, windows=6)

    assert session._pending_write_samples <= 2 * WINDOW
    assert len(session._pending_writes) <= 2


def test_no_recognition_is_restarted_when_the_utterance_ended_before_the_stop_landed(
    session, vad, clock, azure, recognizer, session_config
):
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    # Budget expires with the stop still in flight, so the utterance is over.
    clock.advance(session_config["flush_budget_ms"] + 1)
    session.process_audio(fakes.silence_window().tobytes())
    assert session.state == "IDLE"

    starts_before = recognizer.calls.count("start")
    azure.stopped()
    clock.advance(MS_PER_WINDOW)
    session.process_audio(fakes.silence_window().tobytes())

    # Ending the utterance clears _start_queued, so nothing reopens recognition
    # over silence; the `else` arm in _drain's start-queued branch is
    # belt-and-braces.
    assert recognizer.calls.count("start") == starts_before
    assert session._recognition_running is False


# --------------------------------------------------------------------------
# Reset between utterances
# --------------------------------------------------------------------------
def test_reset_clears_utterance_state_and_the_vad(session, vad, clock):
    fakes.open_utterance(session, vad, clock)
    session._latest_partial = "something"
    resets_before = vad.resets

    session.reset()

    assert session.state == "IDLE"
    assert session.transcript_id is None
    assert session._latest_partial == ""
    assert session._partials_emitted is False
    assert session._utterance_run_id == -1
    assert len(session._pre_roll) == 0
    assert len(session._window_buffer) == 0
    assert session._recognition_running is False
    assert vad.resets == resets_before + 1


def test_a_second_utterance_gets_a_new_transcript_id(session, vad, clock, azure):
    first = fakes.open_utterance(session, vad, clock)[0]
    azure.partial("Hello")
    fakes.endpoint(session, vad, clock)
    azure.final("Hello, this is a test")
    azure.stopped()
    fakes.drive(session, vad, clock, speech=False, windows=1)
    assert session.state == "IDLE"

    second = fakes.open_utterance(session, vad, clock)[0]

    assert second.speech_started is True
    assert second.transcript_id != first.transcript_id
    assert session._latest_partial == ""     # utterance 1's text did not survive


def test_the_vad_keeps_its_state_from_one_utterance_to_the_next(
    session, vad, clock, azure
):
    """The audio is one continuous stream, so the model is never reset between
    utterances: neither when a flush ends on its own, nor when speech ends it."""
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    azure.final("Hello")
    azure.stopped()
    fakes.drive(session, vad, clock, speech=False, windows=1)
    assert session.state == "IDLE"

    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    fakes.drive(session, vad, clock, speech=True, windows=1)   # speech ends the flush

    assert session.state == "SPEAKING"
    assert vad.resets == 0
