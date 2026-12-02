"""Opt-in tier: the real Azure Speech resource.

    cd tts-service && python -m pytest --azure-integration -m azure_integration -s

Needs AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in the environment, and it is
billed: about twenty short sentences per run. Without --azure-integration
every test here is skipped; with it and no key the run FAILS instead of
skipping, because an opt-in tier that passes by skipping is a lie.

These assert BEHAVIOUR, never wall-clock thresholds: latency is recorded with
record_property and printed, so a slow link produces a number to look at and
not a red build with no defect behind it. The one timing assertion is
RELATIVE: the first streamed chunk must arrive before the stream finishes,
which is a property of the code, not of the network.

Audio is written to tmp_path and the path is printed, so there is something to
listen to.

conftest's autouse fake-SDK fixture stands down for anything marked
azure_integration, so this talks to the real wheel and the real environment.
"""

import os
import time
import wave

import numpy as np
import pytest

import fakes
from providers.azure_provider import AzureTTSProvider

pytestmark = pytest.mark.azure_integration

PHRASES = {
    "de": "Guten Morgen, haben Sie heute Nacht gut geschlafen?",
    "en": "Good morning, did you sleep well last night?",
    "fr": "Bonjour, avez-vous bien dormi cette nuit?",
    "it": "Buongiorno, ha dormito bene questa notte?",
}


@pytest.fixture
def live_env(monkeypatch, azure_credentials):
    """The real credentials, and otherwise the provider's documented defaults.

    Voice maps exported in the shell are kept, so a deployment's own voices
    can be put through this tier.
    """
    monkeypatch.setenv("AZURE_SPEECH_KEY", azure_credentials.key)
    monkeypatch.setenv("AZURE_SPEECH_REGION", azure_credentials.region)
    # One lane: these tests are sequential, so a second one would never be
    # leased.
    monkeypatch.setenv("AZURE_TTS_MAX_CONCURRENCY", "1")
    return azure_credentials


def write_wav(path, audio_f32, sample_rate):
    pcm = (np.clip(audio_f32, -1.0, 1.0) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


def voice_matrix():
    """Every voice in the two configured maps, as (language, gender, voice)."""
    from providers.azure_provider import _parse_env_map
    rows = []
    for gender, var, default in (
        ("female", "AZURE_TTS_VOICE_FEMALE", AzureTTSProvider.DEFAULT_VOICES_FEMALE),
        ("male", "AZURE_TTS_VOICE_MALE", AzureTTSProvider.DEFAULT_VOICES_MALE),
    ):
        for iso, voice in sorted(_parse_env_map(os.getenv(var, default)).items()):
            rows.append((iso, gender, voice))
    return rows


# ---------------------------------------------------------------------------

def test_the_first_request_after_start_is_served(live_env, record_property):
    """initialize() opens no connection, so the first request pays for it.
    Recorded, not asserted: this is the number a deployment without keep-warm
    sees on its first sentence."""
    async def scenario():
        provider = AzureTTSProvider()
        assert await provider.initialize() is True
        assert provider._sample_rate == 24000, (
            "the agent's LiveKit AudioSource is fixed at 24000Hz")
        try:
            timings = []
            for _ in range(2):
                t0 = time.time()
                first_ms = None
                async for frame, is_final in provider.synthesize_stream(PHRASES["en"]):
                    if first_ms is None and not is_final:
                        first_ms = (time.time() - t0) * 1000
                assert first_ms is not None
                timings.append(round(first_ms))
            record_property("first_chunk_cold_ms", timings[0])
            record_property("first_chunk_warm_ms", timings[1])
            print(f"\n[live] first chunk: {timings[0]}ms on the first request, "
                  f"{timings[1]}ms on the next")
        finally:
            await provider.cleanup()

    fakes.run(scenario())


@pytest.mark.parametrize("iso", sorted(PHRASES))
def test_every_configured_voice_produces_audible_speech(
        live_env, tmp_path, record_property, iso):
    """One sentence per language, per gender, written out for a listen."""
    async def scenario():
        provider = AzureTTSProvider()
        assert await provider.initialize() is True
        try:
            results = []
            for row_iso, gender, voice in voice_matrix():
                if row_iso != iso:
                    continue
                t0 = time.time()
                result = await provider.synthesize(PHRASES[iso], voice=voice,
                                                   language=iso)
                elapsed = (time.time() - t0) * 1000
                assert result is not None, f"{voice} produced no audio"
                audio, rate = result
                assert rate == 24000
                assert audio.dtype == np.float32
                # A real sentence, not a click and not silence.
                duration_s = len(audio) / rate
                assert 0.7 < duration_s < 12.0, f"{voice}: {duration_s:.2f}s"
                assert float(np.abs(audio).max()) > 0.01, f"{voice} is silent"
                path = write_wav(tmp_path / f"{voice}.wav", audio, rate)
                record_property(f"{voice}_ms", round(elapsed))
                results.append((voice, duration_s, path))
            assert results, f"no voice configured for '{iso}'"
            for voice, duration_s, path in results:
                print(f"\n[live] {voice}: {duration_s:.2f}s -> {path}")
        finally:
            await provider.cleanup()

    fakes.run(scenario())


def test_streaming_delivers_a_chunk_before_the_utterance_is_finished(
        live_env, record_property):
    """Relative, not absolute: the first chunk must beat the last one.

    That is the property this provider exists for, and it holds on any link.
    The measured numbers go into record_property.
    """
    long_sentence = " ".join([PHRASES["en"]] * 4)

    async def scenario():
        provider = AzureTTSProvider()
        assert await provider.initialize() is True
        try:
            t0 = time.time()
            first_ms = None
            frames = []
            finals = 0
            async for frame, is_final in provider.synthesize_stream(
                    long_sentence, chunk_size=480):
                if first_ms is None and not is_final:
                    first_ms = (time.time() - t0) * 1000
                if is_final:
                    finals += 1
                else:
                    frames.append(frame)
            total_ms = (time.time() - t0) * 1000

            assert finals == 1, "exactly one is_final frame"
            assert len(frames) > 1
            assert first_ms is not None and first_ms < total_ms
            audio = np.concatenate(frames)
            assert len(audio) / 24000 > 2.0
            record_property("first_chunk_ms", round(first_ms))
            record_property("total_ms", round(total_ms))
            print(f"\n[live] first chunk {first_ms:.0f}ms, total {total_ms:.0f}ms, "
                  f"{len(audio) / 24000:.2f}s of audio")
        finally:
            await provider.cleanup()

    fakes.run(scenario())


def test_a_wrong_voice_name_raises_instead_of_returning_silence(live_env):
    """A rejected key or a retired voice must not look like an empty
    sentence."""
    async def scenario():
        provider = AzureTTSProvider()
        assert await provider.initialize() is True
        try:
            with pytest.raises(RuntimeError) as excinfo:
                await provider.synthesize(PHRASES["en"],
                                          voice="en-US-NoSuchVoiceNeural")
            assert "cancelled" in str(excinfo.value).lower()
        finally:
            await provider.cleanup()

    fakes.run(scenario())


def test_a_bad_key_raises_rather_than_going_quiet(live_env, monkeypatch,
                                                  azure_credentials):
    """Same shape as the wrong voice, different cause. Uses a syntactically
    valid but wrong key, so nothing real is exercised beyond the rejection."""
    monkeypatch.setenv("AZURE_SPEECH_KEY", "0" * len(azure_credentials.key))

    async def scenario():
        provider = AzureTTSProvider()
        # initialize() sends nothing to Azure, so the provider comes up; the
        # rejection shows on the first request.
        assert await provider.initialize() is True
        try:
            with pytest.raises(RuntimeError) as excinfo:
                await provider.synthesize(PHRASES["en"])
            message = str(excinfo.value)
            assert "cancelled" in message.lower()
            assert "0" * 16 not in message, "the key must not be echoed back"
        finally:
            await provider.cleanup()

    fakes.run(scenario())


def test_capabilities_match_what_the_resource_actually_synthesizes(live_env):
    """Every voice get_capabilities advertises must really exist in this
    region: availability varies by region, and a retired voice only shows at
    request time."""
    async def scenario():
        provider = AzureTTSProvider()
        assert await provider.initialize() is True
        try:
            caps = provider.get_capabilities()
            assert caps.voices and caps.languages
            for voice in caps.voices:
                result = await provider.synthesize("Test.", voice=voice.id)
                assert result is not None, f"{voice.id} advertised but silent"
                audio, rate = result
                assert rate == 24000
                assert len(audio) > 0
        finally:
            await provider.cleanup()

    fakes.run(scenario())
