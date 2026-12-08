"""AzureSTTSession emits the three barge-in signals, from the shared gate.

The agent SDK decides a voice interruption from the VAD alone: it ducks on
``speech_started``, restores the volume on ``speech_ended`` when nothing was
committed, and yields the floor on ``speech_confirmed``: "the user has voiced
``BARGE_IN_MIN_SPEECH_MS`` of real speech, this is not a backchannel". The
session takes all three from the gate, as the other providers do:

  * voiced windows are counted per utterance, across pauses inside it, and
    reset with it; ``speech_confirmed`` fires once, at the threshold;
  * ``speech_ended`` fires on SPEAKING -> MAYBE_ENDING;
  * ``speech_started`` fires again on MAYBE_ENDING -> SPEAKING;
  * the flush adds nothing: the end signal already fired before it, and speech
    during a flush opens a new utterance with its own start.

    cd stt-service && python -m pytest tests/test_azure_barge_in_signals.py
"""

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)
from fakes import MS_PER_WINDOW, windows_for  # noqa: E402


def _flags(events):
    """The boundary signals in order, as short names; text events are skipped."""
    out = []
    for e in events:
        if e.speech_started:
            out.append("started")
        if e.speech_confirmed:
            out.append("confirmed")
        if e.speech_ended:
            out.append("ended")
    return out


def _threshold_windows(session_config):
    return session_config["barge_in_min_speech_ms"] // MS_PER_WINDOW


def test_the_scripted_sequence_yields_the_four_signals_in_order(session, vad, clock, session_config):
    n = _threshold_windows(session_config)

    # Speak past the threshold: started once, then confirmed exactly once.
    talking = fakes.drive(session, vad, clock, speech=True, windows=n + 3)
    # Pause long enough to enter MAYBE_ENDING: ended once.
    pause = fakes.drive(session, vad, clock, speech=False,
                        windows=windows_for(session_config["silence_duration_ms"]))
    assert session.state == "MAYBE_ENDING"
    # Resume: started again (same utterance), no second confirmed.
    resumed = fakes.drive(session, vad, clock, speech=True, windows=2)
    assert session.state == "SPEAKING"

    assert _flags(talking) == ["started", "confirmed"]
    assert _flags(pause) == ["ended"]
    assert _flags(resumed) == ["started"]
    tid = {e.transcript_id for e in talking + pause + resumed if _flags([e])}
    assert len(tid) == 1                                     # one utterance throughout


def test_confirmed_fires_on_the_window_that_reaches_the_threshold(session, vad, clock, session_config):
    n = _threshold_windows(session_config)

    before = fakes.drive(session, vad, clock, speech=True, windows=n - 1)
    at = fakes.drive(session, vad, clock, speech=True, windows=1)
    after = fakes.drive(session, vad, clock, speech=True, windows=3)

    assert "confirmed" not in _flags(before)
    assert _flags(at) == ["confirmed"]
    assert "confirmed" not in _flags(after)                  # once per utterance


def test_an_utterance_shorter_than_the_threshold_never_confirms(session, vad, clock, session_config):
    n = _threshold_windows(session_config)

    events = fakes.open_utterance(session, vad, clock, windows=n - 1)
    events += fakes.endpoint(session, vad, clock)

    assert "confirmed" not in _flags(events)
    assert _flags(events) == ["started", "ended"]


def test_voiced_windows_accumulate_across_a_pause_inside_the_utterance(session, vad, clock, session_config):
    n = _threshold_windows(session_config)
    # A pause shorter than silence_duration_ms keeps the state SPEAKING.
    short_pause = windows_for(session_config["silence_duration_ms"]) - 2

    first = fakes.drive(session, vad, clock, speech=True, windows=n - 2)
    pause = fakes.drive(session, vad, clock, speech=False, windows=short_pause)
    assert session.state == "SPEAKING"
    second = fakes.drive(session, vad, clock, speech=True, windows=2)

    assert "confirmed" not in _flags(first) and _flags(pause) == []
    assert _flags(second) == ["confirmed"]                   # (n-2) + 2 voiced windows


def test_the_pause_itself_does_not_count_as_voice(session, vad, clock, session_config):
    n = _threshold_windows(session_config)
    short_pause = windows_for(session_config["silence_duration_ms"]) - 2

    fakes.drive(session, vad, clock, speech=True, windows=n - 2)
    fakes.drive(session, vad, clock, speech=False, windows=short_pause)
    one_more = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert "confirmed" not in _flags(one_more)               # (n-2) + 1 < n


def test_the_count_resets_with_the_utterance(session, vad, clock, session_config):
    n = _threshold_windows(session_config)

    first = fakes.drive(session, vad, clock, speech=True, windows=n)
    first += fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"
    # Let the flush budget expire so the utterance resolves and the state is IDLE.
    flushing = fakes.drive(session, vad, clock, speech=False,
                           windows=windows_for(session_config["flush_budget_ms"]) + 1)
    assert session.state == "IDLE"

    second = fakes.drive(session, vad, clock, speech=True, windows=n - 1)
    assert "confirmed" not in _flags(second)                 # a fresh count
    second += fakes.drive(session, vad, clock, speech=True, windows=1)

    assert _flags(first) == ["started", "confirmed", "ended"]
    assert _flags(flushing) == []                            # nothing extra during a flush
    assert _flags(second) == ["started", "confirmed"]


def test_speech_during_a_flush_opens_a_new_utterance_with_its_own_start(session, vad, clock, session_config):
    n = _threshold_windows(session_config)
    fakes.drive(session, vad, clock, speech=True, windows=n)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"
    old_tid = session.transcript_id

    resumed = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert session.state == "SPEAKING"
    assert _flags(resumed) == ["started"]
    assert session.transcript_id != old_tid


def test_the_signals_carry_no_text_and_are_not_final(session, vad, clock, session_config):
    n = _threshold_windows(session_config)
    events = fakes.drive(session, vad, clock, speech=True, windows=n)
    events += fakes.drive(session, vad, clock, speech=False,
                          windows=windows_for(session_config["silence_duration_ms"]))

    signals = [e for e in events if e.speech_started or e.speech_confirmed or e.speech_ended]
    assert len(signals) == 3
    assert all(e.text == "" and e.is_final is False for e in signals)
    assert all(e.transcript_id == session.transcript_id for e in signals)


def test_the_threshold_comes_from_the_environment_with_the_documented_default(
        monkeypatch, azure_sdk, fake_vad_factory):
    from providers import azure_provider

    monkeypatch.delenv("BARGE_IN_MIN_SPEECH_MS", raising=False)
    assert azure_provider.AzureSTTProvider().barge_in_min_speech_ms == 600

    monkeypatch.setenv("BARGE_IN_MIN_SPEECH_MS", "450")
    provider = azure_provider.AzureSTTProvider()
    assert provider.barge_in_min_speech_ms == 450
