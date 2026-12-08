"""AzureSTTSession: which locale a session is recognised in.

Azure recognises one locale at a time, and the service is shared by agents
that speak different languages. So the locale is the session's, never the
service's:

* the language the agent declares (``AudioChunk.language``, handed over with
  ``set_language_hint`` before every chunk) picks it through
  ``AZURE_SPEECH_LOCALE_MAP``;
* a session that declares none is recognised in ``AZURE_STT_LOCALE``;
* with neither, the stream fails at its first utterance and says why.

Azure could also identify the language among candidates. It is not used: it
delays every result by seconds and returns nothing for a one-word answer.

    cd stt-service && python -m pytest tests/test_azure_session_language.py
"""

import pytest

import fakes  # noqa: E402  (conftest puts tests/ and src/ on sys.path)


def _config(session_config, **overrides):
    config = dict(session_config)
    config.update(overrides)
    return config


def _turn(session, vad, clock, azure, text="hello there", **final):
    """One whole utterance: speech, silence, Azure's final, back to IDLE."""
    events = fakes.open_utterance(session, vad, clock)
    events += fakes.endpoint(session, vad, clock)
    azure.final(text, **final)
    azure.stopped()
    events += fakes.drive(session, vad, clock, speech=False, windows=1)
    assert session.state == "IDLE"
    return events


def _final(events):
    finals = [e for e in events if e.is_final]
    assert len(finals) == 1
    return finals[0]


# --------------------------------------------------------------------------
# The declared language picks the locale
# --------------------------------------------------------------------------
def test_the_locale_follows_the_declared_language(session, vad, clock, azure, recognizer):
    session.set_language_hint("de")

    final = _final(_turn(session, vad, clock, azure, "guten Morgen"))

    assert recognizer.language == "de-DE"       # through the locale map
    assert final.detected_language == "de"
    assert final.language_confidence == 1.0     # declared, not detected


@pytest.mark.parametrize("hint", ["DE", " de ", "De"])
def test_the_declared_language_is_normalised(session, vad, clock, recognizer, hint):
    session.set_language_hint(hint)
    fakes.open_utterance(session, vad, clock)
    assert recognizer.language == "de-DE"


def test_the_declared_language_wins_over_azure_stt_locale(make_session, vad, clock,
                                                          azure_sdk, session_config):
    """AZURE_STT_LOCALE is for sessions that declare nothing. One service-wide
    locale under agents that speak different languages is the failure this
    whole rule exists to prevent."""
    session = make_session(vad=vad, config=_config(session_config,
                                                   fallback_locale="en-US"))
    session.set_language_hint("de")

    fakes.open_utterance(session, vad, clock)

    assert azure_sdk.speechsdk.recognizers[-1].language == "de-DE"


def test_a_regional_variant_comes_from_the_map(make_session, vad, clock, azure_sdk,
                                               session_config):
    session = make_session(vad=vad, config=_config(
        session_config, locale_map={"de": "de-CH", "en": "en-GB"}))
    session.set_language_hint("de")

    fakes.open_utterance(session, vad, clock)

    assert azure_sdk.speechsdk.recognizers[-1].language == "de-CH"


def test_the_recognizer_is_built_at_the_first_utterance_not_before(
    session, vad, clock, azure_sdk
):
    """By then the declaration has arrived: the server hands it over before
    every chunk. And silence costs nothing, not even a connection."""
    session.set_language_hint("de")
    fakes.drive(session, vad, clock, speech=False, windows=10)
    assert azure_sdk.speechsdk.recognizers == []

    fakes.open_utterance(session, vad, clock)

    assert len(azure_sdk.speechsdk.recognizers) == 1


def test_one_recognizer_serves_every_utterance_of_an_unchanged_language(
    session, vad, clock, azure, azure_sdk
):
    session.set_language_hint("de")

    for _ in range(3):
        session.set_language_hint("de")         # as the server does, every chunk
        _turn(session, vad, clock, azure)

    assert len(azure_sdk.speechsdk.recognizers) == 1
    assert azure_sdk.speechsdk.recognizers[0].calls == ["start", "stop"] * 3


# --------------------------------------------------------------------------
# A declaration that changes
# --------------------------------------------------------------------------
def test_a_changed_declaration_applies_from_the_next_utterance(
    session, vad, clock, azure, azure_sdk
):
    session.set_language_hint("en")
    fakes.open_utterance(session, vad, clock)
    first = azure_sdk.speechsdk.recognizers[-1]
    assert first.language == "en-US"

    # Mid-utterance: the open utterance keeps the recognizer it started with.
    session.set_language_hint("de")
    fakes.drive(session, vad, clock, speech=True, windows=2)
    assert len(azure_sdk.speechsdk.recognizers) == 1

    fakes.endpoint(session, vad, clock)
    azure.final("good morning")
    azure.stopped()
    english = _final(fakes.drive(session, vad, clock, speech=False, windows=1))
    assert english.detected_language == "en"    # what it was recognised in

    events = _turn(session, vad, clock, fakes.Bridge(
        fakes.Latest(azure_sdk.speechsdk.recognizers, "recognizer")), "guten Morgen")

    assert len(azure_sdk.speechsdk.recognizers) == 2
    assert azure_sdk.speechsdk.recognizers[-1].language == "de-DE"
    assert _final(events).detected_language == "de"


def test_the_replaced_recognizer_is_released(session, vad, clock, azure, azure_sdk, reaper):
    session.set_language_hint("en")
    _turn(session, vad, clock, azure)
    first = azure_sdk.speechsdk.recognizers[-1]
    first_stream = azure_sdk.speech_audio.streams[-1]

    session.set_language_hint("de")
    fakes.open_utterance(session, vad, clock)

    # Its signals no longer reach the session, and its stream is closed behind
    # whatever was still queued for it.
    assert [s.handlers for s in first.signals] == [[]] * 5
    assert first_stream.closes == 1
    assert "session s-test recognizer teardown" in reaper.labels
    assert azure_sdk.speech_audio.streams[-1].closes == 0     # the new one lives


def test_events_of_the_replaced_recognizer_cannot_reach_the_new_utterance(
    session, vad, clock, azure, azure_sdk
):
    session.set_language_hint("en")
    fakes.open_utterance(session, vad, clock)
    azure.partial("good")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)
    # Handlers the SDK had already picked up fire after the disconnect.
    old = azure_sdk.speechsdk.recognizers[-1]
    late_final, late_stop = old.recognized.handlers[0], old.session_stopped.handlers[0]

    session.set_language_hint("de")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)   # ends the flush
    late_final(fakes.recognized_event("good morning everyone"))
    late_stop(fakes.session_stopped_event())
    events += fakes.drive(session, vad, clock, speech=True, windows=2)

    texts = [e.text for e in events if e.text]
    assert texts == ["good"]                    # utterance 1, degraded, and nothing else
    assert session._latest_partial == ""        # utterance 2 starts clean
    assert session._recognition_running is True  # and its run was not torn down


def test_a_declaration_that_is_withdrawn_falls_back(session, vad, clock, azure, azure_sdk):
    session.set_language_hint("de")
    _turn(session, vad, clock, azure)

    for cleared in ("", None, "auto", "AUTO"):
        session.set_language_hint(cleared)
        assert session._language_hint is None

    fakes.open_utterance(session, vad, clock)

    assert azure_sdk.speechsdk.recognizers[-1].language == "en-US"   # AZURE_STT_LOCALE


# --------------------------------------------------------------------------
# No declared language
# --------------------------------------------------------------------------
def test_one_fallback_locale_is_what_an_undeclared_session_hears(
    session, vad, clock, azure, recognizer
):
    final = _final(_turn(session, vad, clock, azure))

    assert recognizer.language == "en-US"
    assert final.detected_language == "en"
    # The recognizer hears only this language, so the agent should speak it.
    assert final.language_confidence == 1.0


def test_no_declaration_and_no_fallback_fails_the_stream_at_the_first_utterance(
    make_session, vad, clock, azure_sdk, azure_module, session_config
):
    session = make_session(vad=vad, config=_config(session_config, fallback_locale=""))

    # Silence is fine: nothing has to be recognised yet.
    assert fakes.drive(session, vad, clock, speech=False, windows=5) == []

    with pytest.raises(azure_module.AzureSTTError) as caught:
        fakes.drive(session, vad, clock, speech=True, windows=1)

    message = str(caught.value)
    assert "declares no language" in message
    # Both ways out are named.
    assert "Declare a language on the agent or in the plan" in message
    assert "AZURE_STT_LOCALE" in message
    assert azure_sdk.speechsdk.recognizers == []    # nothing went to Azure


def test_that_failure_is_sticky(make_session, vad, clock, azure_module, session_config):
    session = make_session(vad=vad, config=_config(session_config, fallback_locale=""))
    with pytest.raises(azure_module.AzureSTTError):
        fakes.drive(session, vad, clock, speech=True, windows=1)

    # Not a state to retry out of: every later chunk fails the same way.
    with pytest.raises(azure_module.AzureSTTError, match="declares no language"):
        fakes.drive(session, vad, clock, speech=False, windows=1)


def test_a_declaration_that_arrives_before_the_first_word_is_in_time(
    make_session, vad, clock, azure_sdk, session_config
):
    """A plan may declare its language after the stream opened."""
    session = make_session(vad=vad, config=_config(session_config, fallback_locale=""))
    fakes.drive(session, vad, clock, speech=False, windows=5)

    session.set_language_hint("de")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert [e.speech_started for e in events] == [True]
    assert azure_sdk.speechsdk.recognizers[-1].language == "de-DE"


def test_a_language_the_map_does_not_cover_fails_and_names_it(
    session, vad, clock, azure_sdk, azure_module
):
    session.set_language_hint("pt")

    with pytest.raises(azure_module.AzureSTTError) as caught:
        fakes.drive(session, vad, clock, speech=True, windows=1)

    message = str(caught.value)
    assert "'pt'" in message
    assert "AZURE_SPEECH_LOCALE_MAP" in message
    # The fallback locale is NOT used: the agent speaks Portuguese, and
    # hearing English instead is exactly the mismatch to avoid.
    assert azure_sdk.speechsdk.recognizers == []


# --------------------------------------------------------------------------
# What a final says about its language
# --------------------------------------------------------------------------
def test_the_language_comes_from_the_session_not_from_the_result(
    session, vad, clock, azure
):
    # A real result carries a PrimaryLanguage block with the level "Unknown".
    # The session knows which locale it asked for and reports that.
    session.set_language_hint("de")

    final = _final(_turn(session, vad, clock, azure, "guten Morgen"))

    assert (final.detected_language, final.language_confidence) == ("de", 1.0)


def test_a_degraded_final_names_its_language_too(session, vad, clock, azure,
                                                 session_config):
    """It was recognised in the session's locale all the same, and the agent's
    language must not wobble because Azure's final was late."""
    session.set_language_hint("de")
    fakes.open_utterance(session, vad, clock)
    azure.partial("guten Mor")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)

    clock.advance(session_config["flush_budget_ms"] + 1)
    final = _final(session.process_audio(fakes.silence_window().tobytes()))

    assert final.text == "guten Mor"
    assert (final.detected_language, final.language_confidence) == ("de", 1.0)


def test_partials_and_boundary_events_never_name_a_language(session, vad, clock, azure):
    session.set_language_hint("de")
    events = fakes.open_utterance(session, vad, clock)
    azure.partial("guten")
    events += fakes.drive(session, vad, clock, speech=True, windows=1)

    assert events and not any(e.is_final for e in events)
    assert {(e.detected_language, e.language_confidence) for e in events} == {("", 0.0)}
