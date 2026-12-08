"""Live tier: the real Azure Speech endpoint, opt in with --azure-integration.

    cd stt-service && python -m pytest --azure-integration -m azure_integration -s
    SILERO_VAD_CACHE_DIR=~/.cache/silero-vad python -m pytest --azure-integration \
        -m 'needs_vad_model and azure_integration' -s

Needs ``AZURE_SPEECH_KEY`` and ``AZURE_SPEECH_REGION`` in the environment, and
it is billed: a handful of synthesised sentences and well under a minute of
recognition per run.

This is the part a healthy Azure resource does NOT prove: that the provider
still emits partials before the final, that the final's confidence clears
``AZURE_STT_CONFIDENCE_FLOOR`` (a round trip that "works" while the floor
would discard the result is not a pass), that a one-word answer comes out as a
turn, that two sessions are recognised in two languages, and that a rejected
key surfaces as an exception and not as silence.

No fakes here except the VAD script, so the tier runs without the VAD model;
the provider is built from the environment exactly as the service builds it.
Latency is recorded and printed (``-s``), never asserted: a slow link is not a
defect.
"""

import os
import time
import urllib.error
import urllib.request
import wave

import numpy as np
import pytest

import fakes  # noqa: E402

pytestmark = pytest.mark.azure_integration

WINDOW = fakes.WINDOW
SAMPLE_RATE = 16000

# (text, voice, locale) per language, for the synthesised input.
SENTENCES = {
    "en": ("Good morning, did you sleep well last night?", "en-US-JennyNeural", "en-US"),
    "de": ("Guten Morgen, haben Sie heute Nacht gut geschlafen?", "de-DE-KatjaNeural", "de-DE"),
}
SHORT_WORDS = {
    "en": ("Okay.", "en-US-JennyNeural", "en-US"),
    "de": ("Ja.", "de-DE-KatjaNeural", "de-DE"),
}

# Small enough that the trailing silence in a synthesised clip ends the turn,
# large enough not to fragment it. Real time passes here; there is no FakeClock
# in this tier.
LIVE_CONFIG = {
    "silence_duration_ms": 240,
    "continuation_window_ms": 240,
    "max_endpointing_delay_ms": 2000,
    "max_speech_duration_ms": 30000,
    "audio_inactivity_timeout_ms": 5000,
    "rms_threshold": 0.008,
    "barge_in_min_speech_ms": 600,
    "flush_budget_ms": 1500,
    "event_queue_max": 256,
}


# --------------------------------------------------------------------------
# Audio in
# --------------------------------------------------------------------------
def _synthesize_pcm(credentials, text, voice, locale):
    """One sentence as headerless 16 kHz mono PCM, via Azure's REST TTS."""
    ssml = (
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' "
        f"xml:lang='{locale}'><voice name='{voice}'>{text}</voice></speak>"
    )
    request = urllib.request.Request(
        f"https://{credentials.region}.tts.speech.microsoft.com/cognitiveservices/v1",
        data=ssml.encode("utf-8"),
        headers={
            "Ocp-Apim-Subscription-Key": credentials.key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "raw-16khz-16bit-mono-pcm",
            "User-Agent": "stella-stt-tests",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.read()
    except urllib.error.HTTPError as e:
        pytest.fail(f"REST synthesis for the STT input failed: {e.code} {e.reason}")


def _read_wav(path):
    with wave.open(path, "rb") as handle:
        assert handle.getframerate() == SAMPLE_RATE and handle.getnchannels() == 1, (
            f"{path} must be 16 kHz mono")
        return handle.readframes(handle.getnframes())


@pytest.fixture(scope="session")
def spoken(azure_credentials):
    """16 kHz mono PCM per language, synthesised once per run.

    ``AZURE_STT_TEST_WAV`` replaces the English sentence with a real speaker's
    recording, when there is one.
    """
    cache = {}

    def _get(language, table=SENTENCES):
        key = (language, id(table))
        if key not in cache:
            override = (os.getenv("AZURE_STT_TEST_WAV") or "").strip()
            if override and language == "en" and table is SENTENCES:
                cache[key] = _read_wav(override)
            else:
                cache[key] = _synthesize_pcm(azure_credentials, *table[language])
        return np.frombuffer(cache[key], dtype=np.int16)

    return _get


def _silence(ms):
    return np.zeros(SAMPLE_RATE * ms // 1000, dtype=np.int16)


# --------------------------------------------------------------------------
# The provider, built the way the service builds it
# --------------------------------------------------------------------------
@pytest.fixture
def live_provider(azure_credentials, monkeypatch, request):
    """A real, initialized AzureSTTProvider against the real endpoint."""
    from providers import azure_provider

    if not azure_provider.AZURE_SPEECH_AVAILABLE:
        pytest.fail("azure-cognitiveservices-speech is not installed in this "
                    "interpreter; the live tier cannot run")

    for name in list(os.environ):
        if name.startswith(("AZURE_STT_", "AZURE_SPEECH_LOCALE")):
            monkeypatch.delenv(name, raising=False)

    if "needs_vad_model" not in request.keywords:
        # Scripted VAD: this tier is about Azure, not about the VAD model, so
        # it must run where the model is absent.
        monkeypatch.setattr(azure_provider, "create_vad", fakes.make_vad_factory())
        monkeypatch.setattr(azure_provider, "find_vad_model", lambda: "<scripted>")

    provider = azure_provider.AzureSTTProvider()
    assert fakes.run(provider.initialize()) is True, (
        f"initialize() failed against {azure_credentials!r}"
    )
    yield provider
    fakes.run(provider.cleanup())


@pytest.fixture
def open_session(live_provider, azure_module):
    """Factory for sessions on a scripted VAD, so the timeline is the test's."""
    made = []

    def _open(hint=None, fallback_locale="", **overrides):
        vad = fakes.ScriptedVAD()
        config = dict(LIVE_CONFIG)
        config.update(locale_map=live_provider.locale_map,
                      fallback_locale=fallback_locale,
                      vad_threshold=live_provider.vad_threshold,
                      confidence_floor=live_provider.confidence_floor)
        config.update(overrides)
        session = azure_module.AzureSTTSession(
            session_id=f"live-{len(made)}",
            participant_id="live-participant",
            speech_config=live_provider.speech_config,
            vad_factory=lambda: vad,
            reaper=live_provider._reaper,
            config=config,
        )
        session.set_language_hint(hint)
        made.append(session)
        return session, vad

    yield _open
    for session in made:
        session.close()


def _feed(session, vad, samples, *, speech, realtime=True):
    """Push audio one window at a time, paced like a real stream.

    Returns ``(elapsed_seconds, event)`` pairs so "a partial arrived strictly
    before the final" is a question about the recorded order, not about timing.
    """
    collected = []
    start = time.monotonic()
    data = np.asarray(samples, dtype=np.int16)
    for offset in range(0, len(data) - WINDOW + 1, WINDOW):
        vad.default = speech
        for event in session.process_audio(data[offset:offset + WINDOW].tobytes()):
            collected.append((time.monotonic() - start, event))
        if realtime:
            time.sleep(WINDOW / SAMPLE_RATE)
    return collected


def _say(session, vad, samples):
    """One utterance and the silence that ends it. Returns its timeline."""
    timeline = _feed(session, vad, samples, speech=True)
    offset = len(samples) / SAMPLE_RATE
    timeline += [(offset + t, e) for t, e in _feed(session, vad, _silence(2500), speech=False)]
    return timeline


def _finals(timeline):
    return [e for _, e in timeline if e.is_final]


# --------------------------------------------------------------------------
# Partials before the final, and a usable confidence
# --------------------------------------------------------------------------
def test_a_real_utterance_yields_partials_before_the_final(open_session, spoken,
                                                           record_property):
    session, vad = open_session(hint="en")

    timeline = _say(session, vad, spoken("en"))

    partials = [(t, e) for t, e in timeline if not e.is_final and e.text]
    finals = [(t, e) for t, e in timeline if e.is_final]
    started = [e for _, e in timeline if e.speech_started]

    assert len(started) == 1, "exactly one speech_started for one utterance"
    assert partials, ("no partial ever arrived: barge-in and the degrade path "
                      "both depend on these")
    assert len(finals) == 1
    assert partials[0][0] < finals[0][0], "the final must not be the first thing seen"

    final = finals[0][1]
    assert final.text.strip(), "empty final for a clearly-spoken sentence"
    assert (final.detected_language, final.language_confidence) == ("en", 1.0)
    record_property("final_text", final.text)
    record_property("partials", len(partials))
    record_property("wait_for_final_ms", final.decode_ms)
    print(f"\n[live] {len(partials)} partial(s), first after {partials[0][0] * 1000:.0f}ms; "
          f"final={final.text!r} confidence={final.confidence:.4f} "
          f"waited {final.decode_ms}ms for it")


def test_the_final_confidence_clears_the_configured_floor(open_session, spoken,
                                                          live_provider, record_property):
    """A round trip that "works" while the floor would discard the result is
    not a pass: the floor is applied to exactly this number."""
    session, vad = open_session(hint="en")

    finals = _finals(_say(session, vad, spoken("en")))

    assert finals, "no final at all"
    final = finals[0]
    record_property("confidence", final.confidence)
    record_property("confidence_floor", live_provider.confidence_floor)

    assert session.degraded_finals == 0, (
        "degraded to a partial instead of receiving Azure's final: the flush "
        f"budget ({session.flush_budget_ms}ms) was too short, or the stop wedged"
    )
    assert final.confidence >= live_provider.confidence_floor, (
        f"clean speech scored {final.confidence:.4f}, below the configured floor "
        f"{live_provider.confidence_floor}: every turn would be discarded"
    )
    assert session.discarded_finals == 0
    assert session.low_confidence_finals == 0
    assert session.stale_events == 0
    # The analytics fields are filled by the gate and the flush.
    assert final.speech_ms > 0 and final.trailing_silence_ms > 0


def test_counters_stay_clean_across_two_consecutive_turns(open_session, spoken,
                                                          record_property):
    """Turn 2 must not carry turn 1's transcript: the run-id check is what
    stops Azure's late final from being prefixed onto the next utterance."""
    session, vad = open_session(hint="en")
    finals = []

    for _ in range(2):
        finals += _finals(_say(session, vad, spoken("en")))

    assert len(finals) == 2
    assert finals[0].transcript_id != finals[1].transcript_id
    # Same sentence twice: turn 2 must not be roughly twice as long.
    assert len(finals[1].text) < 1.5 * len(finals[0].text), (
        f"turn 2 looks prefixed with turn 1: {finals[1].text!r}"
    )
    record_property("stale_events", session.stale_events)
    print(f"\n[live] turn1={finals[0].text!r}\n[live] turn2={finals[1].text!r}")


def test_the_locale_follows_the_declared_language(open_session, spoken):
    """The same service, two sessions, two languages."""
    german, german_vad = open_session(hint="de")
    english, english_vad = open_session(hint="en")

    de = _finals(_say(german, german_vad, spoken("de")))
    en = _finals(_say(english, english_vad, spoken("en")))

    assert [f.detected_language for f in de + en] == ["de", "en"]
    assert "morgen" in de[0].text.lower()
    assert "morning" in en[0].text.lower()
    print(f"\n[live] de={de[0].text!r}\n[live] en={en[0].text!r}")


@pytest.mark.parametrize("language", ["de", "en"])
def test_a_one_word_answer_still_yields_a_final(open_session, spoken, language):
    """ "Yes" and "no" are whole turns in a conversation. The audio is over
    almost as soon as it began, so the final has to come out of the flush."""
    session, vad = open_session(hint=language)

    finals = _finals(_say(session, vad, spoken(language, SHORT_WORDS)))

    print(f"\n[live] one word, pinned {language}: "
          f"{[(f.text, round(f.confidence, 2), f.decode_ms) for f in finals]}")
    assert len(finals) == 1
    assert finals[0].text.strip()
    assert finals[0].detected_language == language


def test_a_session_without_a_language_is_recognised_in_the_fallback_locale(
        open_session, spoken):
    session, vad = open_session(fallback_locale="en-US")

    finals = _finals(_say(session, vad, spoken("en")))

    assert len(finals) == 1
    assert "morning" in finals[0].text.lower()
    assert (finals[0].detected_language, finals[0].language_confidence) == ("en", 1.0)


def test_a_rejected_key_raises_out_of_process_audio(azure_credentials, monkeypatch,
                                                    azure_module, spoken):
    """No retry, no fallback, no silence: the failure reaches the caller,
    which fails the RPC."""
    monkeypatch.setenv("AZURE_SPEECH_KEY", "0" * len(azure_credentials.key))
    monkeypatch.setattr(azure_module, "create_vad", fakes.make_vad_factory())
    monkeypatch.setattr(azure_module, "find_vad_model", lambda: "<scripted>")

    provider = azure_module.AzureSTTProvider()
    assert fakes.run(provider.initialize()) is True   # a bad key is not visible here
    session = provider.create_session("live-badkey", "p")
    session.set_language_hint("en")
    vad = session._ensure_vad()

    try:
        with pytest.raises(azure_module.AzureSTTError) as caught:
            for _ in range(3):
                _feed(session, vad, spoken("en")[:SAMPLE_RATE], speech=True)
        assert "azure recognition failed" in str(caught.value)
        print(f"\n[live] rejected key surfaced as: {caught.value}")
    finally:
        session.close()
        fakes.run(provider.cleanup())


# --------------------------------------------------------------------------
# With the real Silero VAD
# --------------------------------------------------------------------------
@pytest.mark.needs_vad_model
def test_the_real_vad_fires_speech_started_on_a_second_burst(live_provider, spoken,
                                                             record_property):
    """Barge-in: speech after a pause must open a NEW utterance, and the
    ``speech_started`` that drives it must not wait out the flush budget."""
    session = live_provider.create_session("live-barge-in", "p")
    assert session is not None
    session.set_language_hint("en")

    speech = spoken("en")
    stream = np.concatenate([speech, _silence(2600), speech, _silence(3000)])
    window = int(session._ensure_vad().window_size())

    timeline = []
    start = time.monotonic()
    try:
        for offset in range(0, len(stream) - window + 1, window):
            for event in session.process_audio(stream[offset:offset + window].tobytes()):
                timeline.append((time.monotonic() - start, event))
            time.sleep(window / SAMPLE_RATE)
    finally:
        session.close()

    started = [t for t, e in timeline if e.speech_started]
    confirmed = [t for t, e in timeline if e.speech_confirmed]
    finals = [e for _, e in timeline if e.is_final and e.text]
    record_property("speech_started_at", [round(t, 3) for t in started])
    print(f"\n[live] speech_started at {[round(t, 3) for t in started]}s, "
          f"speech_confirmed at {[round(t, 3) for t in confirmed]}s, "
          f"finals={[e.text for e in finals]}")

    assert len(started) >= 2, (
        "the second burst did not open a new utterance: barge-in is broken"
    )
    assert len(confirmed) >= 2, "each burst is long enough to take the floor"
    assert len(finals) == 2
    assert all("morning" in f.text.lower() for f in finals)
    # The onset of burst 2 must be noticed while it is still burst 2, not
    # after the first turn's flush budget has run out.
    gap = started[1] - started[0]
    assert gap < (len(speech) / SAMPLE_RATE) + 3.5
