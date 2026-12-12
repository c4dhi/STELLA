"""AzureSTTSession is driven by incoming audio: a contract with the agent SDK.

While the agent's microphone path is muted, the SDK keeps the STT stream fed
with SILENCE instead of sending nothing. These two tests are why that matters
for this session:

* it has no timer and no thread of its own that emits: SDK events are drained,
  and every limit (silence, continuation window, flush budget, inactivity) is
  checked, only inside ``process_audio``. With no audio, an utterance that was
  open when the mute began stays open, and its whole backlog comes out on the
  first chunk AFTER the mute lifts, as a stale user turn;
* zeros take the silence path, so the gate closes that utterance while the
  mute is still on, within silence + continuation window + flush budget.

No provider code is specific to this file; it documents a contract.

    cd stt-service && python -m pytest tests/test_azure_session_audio_driven.py
"""

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)
from fakes import MS_PER_WINDOW, windows_after, windows_for  # noqa: E402


def _open_with_partial(session, vad, clock, azure, text="Yes that"):
    """An utterance the consumer has already seen text for."""
    fakes.open_utterance(session, vad, clock)
    azure.partial(text)
    fakes.drive(session, vad, clock, speech=True, windows=1)
    assert session.state == "SPEAKING"


def _feed_zeros_until_final(session, clock, max_windows):
    """Feed zero windows one call at a time; return (windows fed, finals)."""
    for fed in range(1, max_windows + 1):
        clock.advance(MS_PER_WINDOW)
        events = session.process_audio(fakes.silence_window().tobytes())
        finals = [e for e in events if e.is_final]
        if finals:
            return fed, finals
    return max_windows, []


def test_silence_closes_an_open_utterance(session, vad, clock, azure, session_config):
    _open_with_partial(session, vad, clock, azure)

    # Silence timer (starts on the first zero window), then the continuation
    # window, then the flush budget running out with no Azure final.
    bound = (
        windows_for(session_config["silence_duration_ms"])
        + windows_after(session_config["continuation_window_ms"])
        + windows_after(session_config["flush_budget_ms"])
    )
    fed, finals = _feed_zeros_until_final(session, clock, max_windows=bound)

    assert finals, f"no final within {bound} zero windows"
    assert finals[0].text == "Yes that"      # degraded to the partial; still closed
    assert fed <= bound
    assert session.state == "IDLE"         # the next utterance starts clean


def test_no_audio_means_no_events(session, vad, clock, azure, session_config):
    _open_with_partial(session, vad, clock, azure)

    # Muting by skipping: the clock runs far past every timer the session has,
    # but nothing calls process_audio, so nothing can notice.
    clock.advance(10 * (
        session_config["silence_duration_ms"]
        + session_config["continuation_window_ms"]
        + session_config["flush_budget_ms"]
        + session_config["audio_inactivity_timeout_ms"]
    ))
    assert session.state == "SPEAKING"     # still open

    # Audio resumes: muting has lifted, the agent's gate is open: and only
    # now is the utterance closed and delivered.
    fed, finals = _feed_zeros_until_final(
        session, clock, max_windows=1 + windows_after(session_config["flush_budget_ms"])
    )

    assert [e.text for e in finals] == ["Yes that"]
    assert fed > 1                         # the first chunk only noticed the gap
