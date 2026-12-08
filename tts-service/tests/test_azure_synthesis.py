"""AzureTTSProvider: initialize(), synthesize(), synthesize_stream(), cleanup().

The load-bearing properties, in the order they cost the most when they break:

  * streaming is REAL: a frame is yielded as soon as it is read, before the
    rest of the utterance exists. `ReadGate` proves that without timing
    anything: the fake refuses to serve read #2 until the test says so, and
    the test has the first frame in hand before it says so;
  * the output format is Raw24Khz16BitMonoPcm and the reported rate is 24000.
    AudioChunk carries no sample rate and the agent plays every chunk at
    24000, so a regression here is silent pitch corruption, not an error;
  * an unknown voice fails loudly. start_speaking_*_async reports
    SynthesizingAudioStarted even for a rejected key or a retired voice name
    and read_data then returns 0, so without _raise_if_cancelled a bad voice
    is indistinguishable from an empty sentence;
  * barge-in stops the abandoned synthesis, so the next sentence does not
    queue behind an utterance nobody is listening to;
  * nothing is sent to Azure outside a request: no warm-up at start.

    cd tts-service && python -m pytest tests/test_azure_synthesis.py

Async code runs through fakes.run(); no sleeps and no wall-clock assertions.
"""

import asyncio

import numpy as np
import pytest

import fakes
from providers import azure_provider


def idle_lanes(provider):
    return provider._pool._idle.qsize()


# ---------------------------------------------------------------------------
# initialize(): configuration errors
# ---------------------------------------------------------------------------

def test_initialize_returns_false_when_the_sdk_is_absent(make_provider, monkeypatch):
    """Not available is not the same as misconfigured.

    This asymmetry is deliberate: a missing wheel returns False so the engine
    can say "provider not available", while a bad configuration raises. Do not
    tidy one into the other.
    """
    monkeypatch.setattr(azure_provider, "AZURE_SDK_AVAILABLE", False)
    provider = make_provider()
    assert fakes.run(provider.initialize()) is False


@pytest.mark.parametrize("env,named,not_named", [
    ({"AZURE_SPEECH_KEY": ""}, "AZURE_SPEECH_KEY is not set", "AZURE_SPEECH_REGION"),
    ({"AZURE_SPEECH_KEY": "   "}, "AZURE_SPEECH_KEY is not set", "AZURE_SPEECH_REGION"),
    ({"AZURE_SPEECH_KEY": None}, "AZURE_SPEECH_KEY is not set", "AZURE_SPEECH_REGION"),
    ({"AZURE_SPEECH_REGION": ""}, "AZURE_SPEECH_REGION is not set", "AZURE_SPEECH_KEY"),
    ({"AZURE_SPEECH_REGION": None}, "AZURE_SPEECH_REGION is not set", "AZURE_SPEECH_KEY"),
    ({"AZURE_SPEECH_KEY": "", "AZURE_SPEECH_REGION": ""},
     "AZURE_SPEECH_KEY and AZURE_SPEECH_REGION are not set", None),
])
def test_initialize_raises_and_names_a_missing_credential(
        make_provider, env, named, not_named):
    """Key and region have no default. The error says which one is missing."""
    provider = make_provider(**env)
    with pytest.raises(ValueError) as excinfo:
        fakes.run(provider.initialize())
    message = str(excinfo.value)
    assert named in message
    if not_named:
        assert not_named not in message
    assert provider._initialized is False


def test_initialize_raises_when_there_is_no_voice_to_speak_in(make_provider):
    provider = make_provider(AZURE_TTS_VOICE_FEMALE="not a map")
    with pytest.raises(ValueError) as excinfo:
        fakes.run(provider.initialize())
    assert "has no voice in AZURE_TTS_VOICE_FEMALE (it lists: none)" in str(excinfo.value)


def test_initialize_error_message_never_contains_the_key(make_provider):
    provider = make_provider(AZURE_SPEECH_KEY="super-secret-key", AZURE_SPEECH_REGION="")
    with pytest.raises(ValueError) as excinfo:
        fakes.run(provider.initialize())
    assert "super-secret-key" not in str(excinfo.value)


# ---------------------------------------------------------------------------
# initialize(): SpeechConfig wiring
# ---------------------------------------------------------------------------

def test_initialize_configures_raw_24k_pcm_and_reports_24000(make_provider, azure_sdk):
    provider = make_provider()
    assert fakes.run(provider.initialize()) is True
    assert azure_sdk.config.output_format == "Raw24Khz16BitMonoPcm"
    assert provider._sample_rate == 24000
    assert azure_sdk.config.has_key is True
    assert azure_sdk.config.region == "westeurope"


def test_initialize_sets_the_default_voice_on_the_config(make_provider, azure_sdk):
    provider = make_provider(AZURE_TTS_VOICE_GENDER="male")
    assert fakes.run(provider.initialize()) is True
    assert azure_sdk.config.speech_synthesis_voice_name == "en-US-GuyNeural"


# ---------------------------------------------------------------------------
# initialize(): the pool, and nothing sent to Azure
# ---------------------------------------------------------------------------

def test_initialize_fills_the_pool(make_provider, azure_sdk):
    provider = make_provider(AZURE_TTS_MAX_CONCURRENCY="3")
    assert fakes.run(provider.initialize()) is True
    assert len(azure_sdk.synthesizers) == 3
    assert provider._pool.size == 3
    assert idle_lanes(provider) == 3


def test_initialize_synthesizes_nothing(make_provider, azure_sdk):
    """Every synthesis is billed, and there is no local model to warm. A
    rejected key therefore shows on the first request, not at start."""
    fakes.run(make_provider(AZURE_TTS_MAX_CONCURRENCY="3").initialize())

    assert [s.calls for s in azure_sdk.synthesizers] == [[], [], []]
    assert azure_sdk.streams == []


def test_every_synthesizer_is_built_with_audio_config_none(make_provider, azure_sdk):
    # The SDK default is the host's speaker, which in a container discards the
    # audio.
    fakes.run(make_provider(AZURE_TTS_MAX_CONCURRENCY="2").initialize())
    assert [s.audio_config for s in azure_sdk.synthesizers] == [None, None]


# ---------------------------------------------------------------------------
# synthesize()
# ---------------------------------------------------------------------------

def test_synthesize_returns_float32_at_24000_with_the_exact_samples(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(4800)

    async def scenario():
        provider = await initialized_provider()
        return await provider.synthesize("Good morning")

    audio, sample_rate = fakes.run(scenario())
    assert sample_rate == 24000
    assert audio.dtype == np.float32
    assert len(audio) == 4800
    np.testing.assert_array_equal(audio, fakes.ramp_float32(4800))
    assert audio.min() >= -1.0 and audio.max() < 1.0


def test_synthesize_reads_one_second_at_a_time(initialized_provider, azure_sdk):
    async def scenario():
        provider = await initialized_provider()
        await provider.synthesize("Good morning")
        return provider

    provider = fakes.run(scenario())
    # chunk_bytes = sample_rate * 2, i.e. one second of 16-bit mono audio.
    assert azure_sdk.streams[0].buffer_sizes[0] == provider._sample_rate * 2


@pytest.mark.parametrize("text", ["", "   ", "\n\t "])
def test_synthesize_ignores_empty_text(initialized_provider, azure_sdk, text):
    async def scenario():
        provider = await initialized_provider()
        return await provider.synthesize(text)

    assert fakes.run(scenario()) is None
    assert azure_sdk.all_text() == [] and azure_sdk.all_ssml() == []


def test_synthesize_before_initialize_returns_none(make_provider):
    assert fakes.run(make_provider().synthesize("Good morning")) is None


def test_synthesize_returns_none_on_empty_audio(initialized_provider, azure_sdk):
    azure_sdk.default_payload = b""

    async def scenario():
        provider = await initialized_provider()
        return await provider.synthesize("Good morning")

    assert fakes.run(scenario()) is None


def test_a_cancelled_synthesis_raises_after_draining_and_frees_the_lane(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(480)
    azure_sdk.default_status = fakes.FakeStreamStatus.Canceled
    azure_sdk.default_cancellation = fakes.FakeCancellationDetails(
        reason="Error", error_code="Forbidden", error_details="Invalid subscription key")

    async def scenario():
        provider = await initialized_provider()
        with pytest.raises(RuntimeError) as excinfo:
            await provider.synthesize("Good morning")
        return provider, excinfo.value

    provider, error = fakes.run(scenario())
    assert "Forbidden" in str(error)
    assert "Invalid subscription key" in str(error)
    # Drained, so nothing to stop: but the lane must come back either way.
    assert idle_lanes(provider) == 1
    assert azure_sdk.total_stops() == 0


def test_a_synthesizer_that_fails_to_start_frees_the_lane(
        initialized_provider, azure_sdk):
    async def scenario():
        provider = await initialized_provider()
        azure_sdk.synthesizers[0].start_error = RuntimeError("connection reset")
        with pytest.raises(RuntimeError, match="connection reset"):
            await provider.synthesize("Good morning")
        return provider

    provider = fakes.run(scenario())
    assert idle_lanes(provider) == 1, "a start failure must not leak the lane"
    # Nothing was started, so nothing had to be stopped.
    assert azure_sdk.total_stops() == 0


# ---------------------------------------------------------------------------
# synthesize_stream(): the streaming contract
# ---------------------------------------------------------------------------

def test_stream_yields_progressively_not_after_the_whole_utterance(
        initialized_provider, azure_sdk):
    """The point of this provider: audio while Azure is still synthesizing."""
    gate = fakes.ReadGate(allow=1)

    async def scenario():
        provider = await initialized_provider()
        # Arm the gate once the provider is up.
        azure_sdk.default_payload = fakes.ramp_pcm(4800)  # 200ms at 24kHz
        azure_sdk.default_gate = gate
        agen = provider.synthesize_stream("Good morning", chunk_size=480)

        first, is_final = await agen.__anext__()
        stream = azure_sdk.streams[0]
        # The first frame is in hand while nine tenths of the audio has
        # provably not been read yet.
        assert stream.reads == 1
        assert stream.reads * 480 * 2 < len(azure_sdk.default_payload)
        assert is_final is False
        assert len(first) == 480

        gate.open()
        rest = [chunk async for chunk in agen]
        return first, rest, stream

    first, rest, stream = fakes.run(scenario())
    assert stream.reads == 11  # 10 full frames + the read that returns 0
    frames = [first] + [frame for frame, _ in rest]
    np.testing.assert_array_equal(
        np.concatenate(frames), np.frombuffer(fakes.ramp_pcm(4800), dtype=np.int16))


def test_stream_sets_is_final_exactly_once_on_the_last_chunk(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(1440)  # exactly 3 x 480

    async def scenario():
        provider = await initialized_provider()
        return [(len(frame), is_final) async for frame, is_final
                in provider.synthesize_stream("Good morning", chunk_size=480)]

    chunks = fakes.run(scenario())
    flags = [is_final for _, is_final in chunks]
    assert flags.count(True) == 1
    assert flags[-1] is True
    assert all(flag is False for flag in flags[:-1])
    assert [size for size, _ in chunks] == [480, 480, 480, 0]


def test_stream_frames_are_int16_and_chunk_sized(initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(1000)

    async def scenario():
        provider = await initialized_provider()
        return [(frame.dtype, len(frame), is_final) async for frame, is_final
                in provider.synthesize_stream("Good morning", chunk_size=300)]

    chunks = fakes.run(scenario())
    assert len(chunks) == 5  # 300+300+300+100 samples, then the final marker
    assert [size for _, size, _ in chunks] == [300, 300, 300, 100, 0]
    assert all(dtype == np.int16 for dtype, _, _ in chunks)
    assert azure_sdk.streams[0].buffer_sizes[0] == 600  # chunk_size * 2 bytes


def test_stream_reassembles_into_the_same_audio_synthesize_returns(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(2000)

    async def scenario():
        provider = await initialized_provider()
        streamed = [frame async for frame, is_final
                    in provider.synthesize_stream("Good morning", chunk_size=480)
                    if not is_final]
        whole, rate = await provider.synthesize("Good morning")
        return np.concatenate(streamed), whole, rate

    streamed, whole, rate = fakes.run(scenario())
    assert rate == 24000
    np.testing.assert_array_equal(streamed.astype(np.float32) / 32768.0, whole)


@pytest.mark.parametrize("text", ["", "   "])
def test_stream_ignores_empty_text(initialized_provider, azure_sdk, text):
    async def scenario():
        provider = await initialized_provider()
        return [chunk async for chunk in provider.synthesize_stream(text)]

    assert fakes.run(scenario()) == []
    assert azure_sdk.all_text() == []


def test_stream_before_initialize_yields_nothing(make_provider):
    async def scenario():
        provider = make_provider()
        return [chunk async for chunk in provider.synthesize_stream("Good morning")]

    assert fakes.run(scenario()) == []


def test_no_audio_means_no_final_marker(initialized_provider, azure_sdk):
    """A consumer must not see is_final on a stream that produced nothing."""
    azure_sdk.default_payload = b""

    async def scenario():
        provider = await initialized_provider()
        return [chunk async for chunk in provider.synthesize_stream("Good morning")]

    assert fakes.run(scenario()) == []


# ---------------------------------------------------------------------------
# synthesize_stream(): the text/SSML decision
# ---------------------------------------------------------------------------

def test_the_default_voice_at_normal_speed_takes_the_plain_text_path(
        initialized_provider, azure_sdk):
    async def scenario():
        provider = await initialized_provider()
        async for _ in provider.synthesize_stream("Good morning"):
            pass

    fakes.run(scenario())
    assert azure_sdk.all_text() == ["Good morning"]
    assert azure_sdk.all_ssml() == []


@pytest.mark.parametrize("kwargs,env", [
    ({"speed": 1.15}, {}),
    ({"voice": "en-GB-RyanNeural"}, {}),
    ({"language": "fr"}, {}),
    ({"language": "de", "speed": 0.9}, {}),
])
def test_anything_other_than_the_default_travels_as_ssml(
        initialized_provider, azure_sdk, kwargs, env):
    async def scenario():
        provider = await initialized_provider(**env)
        async for _ in provider.synthesize_stream("Good morning", **kwargs):
            pass

    fakes.run(scenario())
    assert azure_sdk.all_text() == []
    assert len(azure_sdk.all_ssml()) == 1


@pytest.mark.parametrize("speed", [0.4, 2.1, 0.0, -1.0, 100.0])
def test_a_speed_outside_the_documented_range_is_ignored_not_clamped(
        initialized_provider, azure_sdk, speed):
    async def scenario():
        provider = await initialized_provider()
        async for _ in provider.synthesize_stream("Good morning", speed=speed):
            pass

    fakes.run(scenario())
    # Back to the plain-text path: no prosody, no reshaped delivery.
    assert azure_sdk.all_text() == ["Good morning"]
    assert azure_sdk.all_ssml() == []


def test_a_per_request_voice_reaches_azure_inside_the_ssml(
        initialized_provider, azure_sdk):
    async def scenario():
        provider = await initialized_provider()
        async for _ in provider.synthesize_stream(
                "Bonjour", voice="fr-FR-DeniseNeural"):
            pass

    fakes.run(scenario())
    ssml = azure_sdk.all_ssml()[0]
    assert 'name="fr-FR-DeniseNeural"' in ssml
    assert 'xml:lang="fr-FR"' in ssml


def test_a_per_turn_language_selects_the_mapped_voice(initialized_provider, azure_sdk):
    async def scenario():
        provider = await initialized_provider()
        async for _ in provider.synthesize_stream("Buongiorno", language="it"):
            pass

    fakes.run(scenario())
    assert 'name="it-IT-ElsaNeural"' in azure_sdk.all_ssml()[0]
    assert 'xml:lang="it-IT"' in azure_sdk.all_ssml()[0]


# ---------------------------------------------------------------------------
# an unknown voice must fail, never substitute
# ---------------------------------------------------------------------------

def test_unknown_voice_fails_loudly_rather_than_going_silent(
        initialized_provider, azure_sdk):
    """A retired or misspelled voice name is the 401 case in disguise.

    Azure accepts the request, sends no audio and cancels the stream, so
    without _raise_if_cancelled this is indistinguishable from "the sentence
    was empty" and the agent retries into silence. The name must also reach
    Azure verbatim: substituting the configured default would hide a
    misconfigured TTS_VOICE instead of surfacing it.
    """
    azure_sdk.default_payload = b""
    azure_sdk.default_status = fakes.FakeStreamStatus.Canceled
    azure_sdk.default_cancellation = fakes.FakeCancellationDetails(
        reason="Error", error_code="BadRequest",
        error_details="The voice de_DE-thorsten-medium is not supported")

    async def scenario():
        provider = await initialized_provider()
        with pytest.raises(RuntimeError) as excinfo:
            async for _ in provider.synthesize_stream(
                    "Good morning", voice="de_DE-thorsten-medium"):
                pass
        return provider, excinfo.value

    provider, error = fakes.run(scenario())
    assert "not supported" in str(error)
    assert "BadRequest" in str(error)
    # Passed through verbatim, not swapped for a voice of the map.
    assert 'name="de_DE-thorsten-medium"' in azure_sdk.all_ssml()[0]
    assert "Neural" not in azure_sdk.all_ssml()[0]
    assert idle_lanes(provider) == 1


def test_unknown_voice_fails_the_same_way_on_the_non_streaming_path(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = b""
    azure_sdk.default_status = fakes.FakeStreamStatus.Canceled
    azure_sdk.default_cancellation = fakes.FakeCancellationDetails(
        error_code="BadRequest", error_details="voice not found")

    async def scenario():
        provider = await initialized_provider()
        with pytest.raises(RuntimeError, match="voice not found"):
            await provider.synthesize("Good morning", voice="nonsense-voice")

    fakes.run(scenario())


# ---------------------------------------------------------------------------
# barge-in
# ---------------------------------------------------------------------------

def test_barge_in_stops_the_abandoned_synthesis_and_returns_the_lane(
        initialized_provider, azure_sdk):
    """The headline case.

    A consumer that stops early closes the generator with Azure still
    synthesizing. Leaving that running makes the *next* sentence, the one the
    barge-in produced, wait seconds for its first chunk.
    """
    azure_sdk.default_payload = fakes.ramp_pcm(24000)  # a full second

    async def scenario():
        provider = await initialized_provider()
        agen = provider.synthesize_stream("Eine sehr lange Antwort", chunk_size=480)
        frame, is_final = await agen.__anext__()
        assert len(frame) == 480 and is_final is False

        await agen.aclose()   # the barge-in
        return provider

    provider = fakes.run(scenario())
    assert azure_sdk.total_stops() == 1, "the abandoned synthesis must be stopped"
    assert idle_lanes(provider) == 1, "and the lane must come back"


def test_a_completed_stream_is_not_stopped(initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(960)

    async def scenario():
        provider = await initialized_provider()
        async for _ in provider.synthesize_stream("Good morning", chunk_size=480):
            pass
        return provider

    provider = fakes.run(scenario())
    assert azure_sdk.total_stops() == 0
    assert idle_lanes(provider) == 1


def test_the_lane_freed_by_a_barge_in_serves_the_next_sentence(
        initialized_provider, azure_sdk):
    """One lane, so the next sentence can only be served if the first released."""
    azure_sdk.default_payload = fakes.ramp_pcm(24000)

    async def scenario():
        provider = await initialized_provider(AZURE_TTS_MAX_CONCURRENCY="1")
        agen = provider.synthesize_stream("Eine sehr lange Antwort", chunk_size=480)
        await agen.__anext__()
        await agen.aclose()

        azure_sdk.default_payload = fakes.ramp_pcm(480)
        frames = [frame async for frame, is_final
                  in provider.synthesize_stream("Kurz.", chunk_size=480)
                  if not is_final]
        return frames

    frames = fakes.run(scenario())
    assert len(frames) == 1 and len(frames[0]) == 480


def test_a_barge_in_on_a_lane_that_will_not_stop_still_conserves_the_pool(
        initialized_provider, azure_sdk):
    azure_sdk.default_payload = fakes.ramp_pcm(24000)

    async def scenario():
        provider = await initialized_provider(AZURE_TTS_MAX_CONCURRENCY="2")
        for synth in azure_sdk.synthesizers:
            synth.stop_error = RuntimeError("stop_speaking timed out")
        agen = provider.synthesize_stream("Eine sehr lange Antwort", chunk_size=480)
        await agen.__anext__()
        await agen.aclose()
        return provider

    provider = fakes.run(scenario())
    assert idle_lanes(provider) == 2, "the stuck lane must have been replaced"
    assert len(azure_sdk.synthesizers) == 3


# ---------------------------------------------------------------------------
# concurrency
# ---------------------------------------------------------------------------

def test_concurrent_requests_use_different_lanes(initialized_provider, azure_sdk):
    """One synthesizer serializes; that is why the pool exists."""
    azure_sdk.default_payload = fakes.ramp_pcm(480)

    async def scenario():
        provider = await initialized_provider(AZURE_TTS_MAX_CONCURRENCY="4")
        results = await asyncio.gather(
            *(provider.synthesize(f"Satz {i}") for i in range(4)))
        return provider, results

    provider, results = fakes.run(scenario())
    assert all(audio is not None for audio, _ in results)
    busy = [s for s in azure_sdk.synthesizers if s.text_calls]
    assert len(busy) == 4, "four concurrent requests must not queue on one lane"
    assert idle_lanes(provider) == 4


# ---------------------------------------------------------------------------
# cleanup
# ---------------------------------------------------------------------------

def test_cleanup_drains_the_pool_and_stops_serving(initialized_provider):
    async def scenario():
        provider = await initialized_provider()
        await provider.cleanup()
        assert provider._initialized is False
        assert provider._pool is None
        assert await provider.synthesize("Good morning") is None
        assert [c async for c in provider.synthesize_stream("Good morning")] == []

    fakes.run(scenario())


def test_cleanup_is_idempotent(initialized_provider):
    async def scenario():
        provider = await initialized_provider()
        await provider.cleanup()
        await provider.cleanup()

    fakes.run(scenario())


# ---------------------------------------------------------------------------
# a request that is cancelled before its first audio
# ---------------------------------------------------------------------------

def _cancel_while_the_start_is_on_its_way(initialized_provider, azure_sdk, call):
    """Hold the SDK inside the start, cancel the caller there, then let the
    start be accepted after all, which is what Azure does: it has the request
    and synthesizes it whether or not anyone is still listening."""
    import threading

    entered, release = threading.Event(), threading.Event()

    async def scenario():
        provider = await initialized_provider()
        lane = azure_sdk.synthesizers[0]
        lane.start_entered, lane.start_release = entered, release

        task = asyncio.ensure_future(call(provider))
        reached = await asyncio.get_running_loop().run_in_executor(None, entered.wait, 5)
        assert reached, "the start was never issued"
        task.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        return provider, lane

    return fakes.run(scenario())


def test_a_stream_cancelled_before_its_first_audio_is_stopped(
        initialized_provider, azure_sdk):
    """A barge-in can land before the first chunk. There is no stream to read
    yet, but Azure already has the sentence: left alone, the next sentence on
    this synthesizer queues behind the whole abandoned one."""
    async def consume(provider):
        async for _ in provider.synthesize_stream("Good morning, this was interrupted"):
            pass

    provider, lane = _cancel_while_the_start_is_on_its_way(
        initialized_provider, azure_sdk, consume)

    assert lane.stops == 1
    assert idle_lanes(provider) == 1


def test_a_synthesis_cancelled_before_its_first_audio_is_stopped(
        initialized_provider, azure_sdk):
    provider, lane = _cancel_while_the_start_is_on_its_way(
        initialized_provider, azure_sdk,
        lambda provider: provider.synthesize("Good morning, this was interrupted"))

    assert lane.stops == 1
    assert idle_lanes(provider) == 1


def test_a_start_that_fails_has_nothing_to_stop(initialized_provider, azure_sdk):
    """The control for the two above: an error from the start itself means
    nothing began, so the synthesizer goes back as it is."""
    async def scenario():
        provider = await initialized_provider()
        lane = azure_sdk.synthesizers[0]
        lane.start_error = RuntimeError("connection refused")
        with pytest.raises(RuntimeError, match="connection refused"):
            await provider.synthesize("Good morning")
        return provider, lane

    provider, lane = fakes.run(scenario())
    assert lane.stops == 0
    assert idle_lanes(provider) == 1
