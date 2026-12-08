"""Azure AI Speech TTS Provider - cloud synthesis with true streaming.

Selected with ``TTS_PROVIDER=azure``, at build time and at runtime: the image
is single-provider, and the Speech SDK is installed only when it was built for
Azure (it is proprietary, see NOTICE.md).

Built for a short time to the first audio:
- A pool of SpeechSynthesizers, one *leased per in-flight request*.
  Synthesizers are kept, not rebuilt, because the connection setup is the
  whole cold/warm gap, and pooled, not shared, because the SDK serializes work
  on a single synthesizer: concurrent requests on one synthesizer queue behind
  each other. This service is one process behind one Service for every agent
  in the deployment, so that queue would be the normal case.
  AZURE_TTS_MAX_CONCURRENCY sizes the pool. The synthesizer released last is
  leased first, so a connection is opened only when the load needs one more.
- A real synthesize_stream() built on start_speaking_*_async() +
  AudioDataStream, which hands back audio while Azure is still synthesizing.
- Raw 24 kHz 16-bit mono PCM out, which is exactly what the agent publishes
  into its 24 kHz LiveKit AudioSource: no resampling anywhere in the path.

A failure raises and is logged: no retry, no fallback to a local provider, no
active health probing. The provider itself sends nothing to Azure outside a
request, so a rejected key shows on the first one it is asked for.
"""

import asyncio
import os
import time
from typing import Optional, Tuple, Dict, AsyncGenerator
from xml.sax.saxutils import escape as xml_escape, quoteattr
import numpy as np

from .base import TTSProvider, ProviderCapabilities, VoiceInfo

# The Speech SDK is in the image only when it was built with
# --build-arg TTS_PROVIDER=azure. The import must not be able to take the
# service down when another provider is the active one.
try:
    import azure.cognitiveservices.speech as speechsdk
    AZURE_SDK_AVAILABLE = True
except ImportError:
    AZURE_SDK_AVAILABLE = False
    speechsdk = None


def _setting(name: str, default: str = '') -> str:
    """Read a setting. Unset or empty means the default.

    A trailing ``# comment`` is tolerated: some env-file parsers (docker's
    ``--env-file``, for one) pass it through as part of the value, and
    ``.env.example`` comments its lines that way. None of the values read
    through here can contain a ``#``; the key is not one of them.
    """
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.split('#', 1)[0].strip() or default


def _parse_env_map(raw: str) -> Dict[str, str]:
    """Parse a `<key>=<value>,<key>=<value>` env var into a dict.

    Used for the two AZURE_TTS_VOICE_* maps, which are keyed by language code.
    Malformed entries are skipped, not fatal: one bad pair should cost that
    language, not the whole service.
    """
    parsed: Dict[str, str] = {}
    for entry in raw.split(','):
        entry = entry.strip()
        if not entry or '=' not in entry:
            continue
        key, value = entry.split('=', 1)
        key, value = key.strip().lower(), value.strip()
        if key and value:
            parsed[key] = value
    return parsed


class _SynthesizerPool:
    """A fixed set of SpeechSynthesizers, one leased per request.

    The SDK serializes synthesis on a single SpeechSynthesizer, so sharing one
    across the process turns concurrent sessions into a queue whose head-of-line
    delay lands on somebody's first audible token. Leasing one per in-flight
    request removes that; keeping them pooled (instead of building one per
    request) keeps the connection open, which is the entire warm/cold gap.

    The pool is fixed-size, not unbounded, because each synthesizer holds a
    connection to Azure: past `size` concurrent requests the extra ones wait,
    which is the same queueing as before but only above a level the operator
    chose.

    Leases are last in, first out. Nothing connects before the first request,
    so a synthesizer's first lease pays for its connection. The one released
    last is the one whose connection is certainly open; handing them out in
    rotation would make each of the first `size` requests open its own.
    """

    def __init__(self, factory, size: int):
        self._factory = factory
        self.size = max(1, size)
        self._idle: Optional[asyncio.Queue] = None

    def fill(self) -> None:
        """Build the synthesizers. Cheap: constructing one does not connect."""
        self._idle = asyncio.LifoQueue()
        for _ in range(self.size):
            self._idle.put_nowait(self._factory())

    async def acquire(self):
        if self._idle is None:
            raise RuntimeError("Azure TTS synthesizer pool is not initialized")
        return await self._idle.get()

    async def release(self, synthesizer, *, abandoned: bool = False) -> None:
        """Return a synthesizer to the pool, resetting it if it was abandoned.

        `abandoned` means a synthesis was still running when the caller let
        go: a barge-in, or an error mid-stream. Azure keeps generating it, and
        the next request on this synthesizer queues behind the whole
        utterance, which costs that request seconds to its first chunk. Since
        the synthesizer is leased to one request at a time, stopping it cannot
        cut off anybody else's sentence.
        """
        if self._idle is None:
            return
        if abandoned:
            synthesizer = await self._stop(synthesizer)
        self._idle.put_nowait(synthesizer)

    async def _stop(self, synthesizer):
        """stop_speaking on a leased synthesizer, or replace it."""
        loop = asyncio.get_event_loop()
        try:
            await loop.run_in_executor(
                None, lambda: synthesizer.stop_speaking_async().get())
            return synthesizer
        except Exception as e:
            # A synthesizer that will not stop is not safe to hand out: the
            # next lease would inherit its backlog. Replacing it costs that
            # request the cold connection setup and nothing else.
            print(f"[Azure TTS] stop_speaking failed ({e}); replacing the synthesizer")
        try:
            return self._factory()
        except Exception as e:
            # Never drop a lane. A pool that shrinks every time this happens
            # eventually starves acquire() forever, whereas an un-stopped
            # synthesizer is only degraded: the next request on it queues
            # behind the backlog.
            print(f"[Azure TTS] Could not replace the synthesizer ({e}); "
                  f"returning it un-stopped")
            return synthesizer

    def drain(self) -> None:
        self._idle = None


class AzureTTSProvider(TTSProvider):
    """Azure AI Speech TTS provider.

    Features:
    - Neural voices per language, picked by the language of each request
      (AZURE_TTS_VOICE_FEMALE / _MALE) or named by the request itself;
      AZURE_TTS_LANGUAGE is the language of a request that names none
    - True streaming synthesis
    - Data residency follows the resource's region, not the voice's locale
    - No GPU, no weights on disk
    """

    # Defaults mirror .env.example, so a missing variable behaves like the
    # documented configuration and not like an empty map.
    DEFAULT_VOICES_FEMALE = ('de=de-DE-SeraphinaMultilingualNeural,en=en-US-JennyNeural,'
                             'fr=fr-FR-DeniseNeural,it=it-IT-ElsaNeural')
    DEFAULT_VOICES_MALE = ('de=de-DE-ConradNeural,en=en-US-GuyNeural,'
                           'fr=fr-FR-HenriNeural,it=it-IT-DiegoNeural')
    # The language of a request that names none, unless AZURE_TTS_LANGUAGE says
    # otherwise.
    DEFAULT_LANGUAGE = 'en'
    # What the agent's LiveKit AudioSource is fixed at, and therefore what
    # this provider produces: AudioChunk carries no sample rate.
    SAMPLE_RATE = 24000
    # How many syntheses may run at once, i.e. how many synthesizers the pool
    # holds. Four sessions speaking simultaneously is a realistic load for one
    # shared tts-service; each lane costs one connection while it is in use.
    DEFAULT_MAX_CONCURRENCY = 4
    # Nothing local to keep warm, and the keep-alive's "Hi." every
    # TTS_KEEPALIVE_INTERVAL seconds would be a billed request.
    keep_warm = False

    def __init__(self):
        self._initialized = False
        self._pool: Optional[_SynthesizerPool] = None
        self._sample_rate = self.SAMPLE_RATE

        if not AZURE_SDK_AVAILABLE:
            print("[Azure TTS] azure-cognitiveservices-speech is not installed. "
                  "Build the tts-service image with --build-arg TTS_PROVIDER=azure")

        self._gender = _setting('AZURE_TTS_VOICE_GENDER', 'female').lower()
        if self._gender not in ('female', 'male'):
            raise ValueError(
                f"AZURE_TTS_VOICE_GENDER='{self._gender}' is neither female nor male")
        self._voices_female = _parse_env_map(
            _setting('AZURE_TTS_VOICE_FEMALE', self.DEFAULT_VOICES_FEMALE))
        self._voices_male = _parse_env_map(
            _setting('AZURE_TTS_VOICE_MALE', self.DEFAULT_VOICES_MALE))
        self._voices = self._voices_male if self._gender == 'male' else self._voices_female

        # The language of a request that names none. The service is shared by
        # agents that may speak different languages, so this is only the
        # default: every request an agent sends normally carries its own. It
        # needs a voice in the default map; initialize() checks that.
        self._language = (self._normalize_language(_setting('AZURE_TTS_LANGUAGE'))
                          or self.DEFAULT_LANGUAGE)
        self._default_voice = self._voices.get(self._language, '')

        self._max_concurrency = self._read_max_concurrency()

        # Request languages we have already complained about, so an agent
        # that speaks an unmapped language logs once per process and not once
        # per sentence.
        self._warned_languages = set()

    @property
    def name(self) -> str:
        return "azure"

    @property
    def is_available(self) -> bool:
        return AZURE_SDK_AVAILABLE

    def _read_max_concurrency(self) -> int:
        """Pool size from AZURE_TTS_MAX_CONCURRENCY, clamped to at least 1.

        Not fatal on a bad value: a nonsense number costs throughput, not
        correctness, so the default is the right answer.
        """
        raw = _setting('AZURE_TTS_MAX_CONCURRENCY')
        if not raw:
            return self.DEFAULT_MAX_CONCURRENCY
        try:
            value = int(raw)
        except ValueError:
            value = 0
        if value < 1:
            print(f"[Azure TTS] Invalid AZURE_TTS_MAX_CONCURRENCY='{raw}', "
                  f"using {self.DEFAULT_MAX_CONCURRENCY}")
            return self.DEFAULT_MAX_CONCURRENCY
        return value

    def _normalize_language(self, language: Optional[str]) -> Optional[str]:
        """Reduce a language hint to a base language code for map lookup.

        "de-CH" -> "de", "de_AT" -> "de", "" / "auto" -> None. The voice maps
        are keyed by the two-letter code the agent's language resolver emits,
        so everything else is a region subtag we discard.
        """
        candidate = (language or "").strip().lower()
        if not candidate or candidate == "auto":
            return None
        return candidate.replace("_", "-").split("-", 1)[0] or None

    def _voice_locale(self, voice: str, language: str) -> str:
        """The locale to stamp on SSML for a voice name.

        Azure voice names are `<locale>-<name>Neural`, and the voice's own
        locale is authoritative: a mismatched xml:lang changes pronunciation.
        A name that does not follow the pattern gets the request's language.
        """
        parts = voice.split('-')
        if len(parts) >= 3:
            return '-'.join(parts[:2])
        return language

    async def initialize(self) -> bool:
        """Initialize the Azure TTS provider.

        Raises, instead of returning False, when the configuration cannot
        produce audio at all (a missing key or region, no voice for the
        default language). Those are operator errors that a `False` would
        reduce to "not available" in the engine's log. Nothing is sent to
        Azure here.
        """
        if not self.is_available:
            print("[Azure TTS] azure-cognitiveservices-speech not available")
            return False

        try:
            print("[Azure TTS] Initializing Azure Speech TTS provider...")

            key = os.getenv('AZURE_SPEECH_KEY', '').strip()
            region = _setting('AZURE_SPEECH_REGION')
            missing = [name for name, value in (
                ("AZURE_SPEECH_KEY", key), ("AZURE_SPEECH_REGION", region)) if not value]
            if missing:
                raise ValueError(
                    f"{' and '.join(missing)} {'is' if len(missing) == 1 else 'are'} not "
                    f"set. TTS_PROVIDER=azure requires both, from your own Azure AI "
                    f"Speech resource"
                )
            if not self._default_voice:
                listed = ', '.join(sorted(self._voices)) or 'none'
                raise ValueError(
                    f"AZURE_TTS_LANGUAGE='{self._language}' has no voice in "
                    f"AZURE_TTS_VOICE_{self._gender.upper()} (it lists: {listed}). Set "
                    f"AZURE_TTS_LANGUAGE to a listed language, or add a voice for it"
                )

            config = speechsdk.SpeechConfig(subscription=key, region=region)
            config.set_speech_synthesis_output_format(
                speechsdk.SpeechSynthesisOutputFormat.Raw24Khz16BitMonoPcm)
            config.speech_synthesis_voice_name = self._default_voice

            # audio_config=None keeps the audio in-process; the default is the
            # host's speaker, which in a container means the audio is discarded.
            self._pool = _SynthesizerPool(
                lambda: speechsdk.SpeechSynthesizer(
                    speech_config=config,
                    audio_config=None,
                ),
                self._max_concurrency,
            )
            self._pool.fill()

            self._initialized = True
            print(f"[Azure TTS] Initialized (region={region}, "
                  f"default voice={self._default_voice}, gender={self._gender}, "
                  f"languages={sorted(self._voices)}, sr={self._sample_rate}, "
                  f"concurrency={self._pool.size})")
            return True

        except Exception as e:
            print(f"[Azure TTS] Initialization failed: {e}")
            import traceback
            traceback.print_exc()
            raise

    def _resolve_voice(self, voice: Optional[str], language: Optional[str]) -> Tuple[str, str]:
        """Pick the voice name and its locale for one request.

        An explicit voice (the deploy UI's voice picker, through
        SynthesizeRequest.voice) wins outright, and an unknown one fails the
        request at Azure: there is no fallback voice. Otherwise the request's
        language selects from the active gender's map, and a language the map
        does not cover is spoken in the default voice.
        """
        code = self._normalize_language(language) or self._language
        if voice:
            return voice, self._voice_locale(voice, code)

        name = self._voices.get(code)
        if not name:
            if language and code not in self._warned_languages:
                self._warned_languages.add(code)
                print(f"[Azure TTS] No {self._gender} voice for language '{code}', "
                      f"using {self._default_voice}")
            name, code = self._default_voice, self._language
        return name, self._voice_locale(name, code)

    def _build_ssml(self, text: str, voice: str, locale: str, speed: float) -> str:
        """Wrap text in SSML so a per-request voice or speed applies.

        A synthesizer is created once with one voice baked into its config,
        so anything that differs from that has to travel as SSML. That is the
        cost of keeping the connection open, and it is far cheaper than a
        fresh synthesizer.
        """
        body = xml_escape(text)
        if speed != 1.0:
            # Azure takes a relative percentage: 1.15 -> "+15.00%".
            body = f'<prosody rate="{(speed - 1.0) * 100:+.2f}%">{body}</prosody>'
        return ('<speak version="1.0" '
                'xmlns="http://www.w3.org/2001/10/synthesis" '
                f'xml:lang={quoteattr(locale)}>'
                f'<voice name={quoteattr(voice)}>{body}</voice></speak>')

    async def _start_stream(
        self,
        synthesizer,
        text: str,
        voice: Optional[str],
        speed: float,
        language: Optional[str],
    ) -> Tuple[object, str]:
        """Kick off synthesis and return (AudioDataStream, voice_name).

        `start_speaking_*` returns as soon as Azure has accepted the request,
        so the audio arrives through the stream while the service is still
        synthesizing. The blocking SDK calls go to the default executor so
        they never park the gRPC event loop.

        `synthesizer` is the caller's lease from the pool; it must not be used
        by anyone else until the stream is drained or stopped.
        """
        voice_name, locale = self._resolve_voice(voice, language)
        # As for the other providers: a speed outside the documented 0.5-2.0
        # range is ignored, not clamped, so a bad value doesn't quietly
        # reshape the delivery.
        use_speed = speed if (speed != 1.0 and 0.5 <= speed <= 2.0) else 1.0

        loop = asyncio.get_event_loop()
        if use_speed != 1.0 or voice_name != self._default_voice:
            ssml = self._build_ssml(text, voice_name, locale, use_speed)
            result = await loop.run_in_executor(
                None,
                lambda: synthesizer.start_speaking_ssml_async(ssml).get()
            )
        else:
            result = await loop.run_in_executor(
                None,
                lambda: synthesizer.start_speaking_text_async(text).get()
            )
        return speechsdk.AudioDataStream(result), voice_name

    async def _read_chunks(
        self,
        stream,
        chunk_bytes: int,
    ) -> AsyncGenerator[np.ndarray, None]:
        """Yield int16 frames off an AudioDataStream until it runs dry.

        read_data() blocks until the next bytes arrive, so it runs in the
        executor too. It insists on a `bytes` buffer and fills it in place via
        ctypes, so each frame is copied out before the next read overwrites it.
        """
        loop = asyncio.get_event_loop()
        buffer = bytes(chunk_bytes)
        while True:
            filled = await loop.run_in_executor(None, stream.read_data, buffer)
            if filled == 0:
                return
            yield np.frombuffer(buffer, dtype=np.int16, count=filled // 2).copy()

    def _raise_if_cancelled(self, stream) -> None:
        """Turn a cancelled stream into an exception.

        This matters more than it looks: start_speaking_*_async() reports
        SynthesizingAudioStarted even for a rejected key, and read_data() then
        simply returns 0. Without this check a bad key or a retired voice name
        is indistinguishable from "the sentence was empty", and the agent
        retries into silence.
        """
        if stream.status != speechsdk.StreamStatus.Canceled:
            return
        details = stream.cancellation_details
        raise RuntimeError(
            f"Azure synthesis cancelled ({details.reason}, {details.error_code}): "
            f"{details.error_details}"
        )

    async def synthesize(
        self,
        text: str,
        voice: Optional[str] = None,
        speed: float = 1.0,
        language: Optional[str] = None,
    ) -> Optional[Tuple[np.ndarray, int]]:
        """Non-streaming synthesis. Drains the stream into one array.

        Returns float32 at 24000 Hz, the rate the agent's LiveKit source
        expects, so nothing downstream resamples.
        """
        if not self._initialized or self._pool is None:
            print("[Azure TTS] Not initialized")
            return None
        if not text or not text.strip():
            return None

        t0 = time.time()
        synthesizer = await self._pool.acquire()
        stream = None
        # True once the synthesizer is idle again: the audio was read to its
        # end, or the start failed and nothing ever began. Whatever else ends
        # this call, a cancellation above all, leaves Azure still working on
        # the sentence, and the synthesizer has to be stopped before it is
        # leased again. That includes a cancellation while the start is still
        # on its way, before there is any stream to read.
        settled = False
        try:
            stream, voice_name = await self._start_stream(
                synthesizer, text, voice, speed, language)
            frames = []
            async for frame in self._read_chunks(stream, self._sample_rate * 2):
                frames.append(frame)
            settled = True
            self._raise_if_cancelled(stream)
        except Exception:
            settled = settled or stream is None
            raise
        finally:
            await self._pool.release(synthesizer, abandoned=not settled)

        if not frames:
            print("[Azure TTS] Synthesis returned empty audio")
            return None

        # int16 -> float32 in [-1, 1). No peak normalization: Azure's output is
        # already consistently leveled, and normalizing per utterance would
        # make the volume pump between sentences.
        audio = np.concatenate(frames).astype(np.float32) / 32768.0
        total_ms = (time.time() - t0) * 1000.0
        print(f"[Azure TTS] Synthesized {len(audio)} samples in {total_ms:.0f}ms (voice={voice_name})")
        return (audio, self._sample_rate)

    async def synthesize_stream(
        self,
        text: str,
        voice: Optional[str] = None,
        speed: float = 1.0,
        chunk_size: int = 480,
        language: Optional[str] = None,
    ) -> AsyncGenerator[Tuple[np.ndarray, bool], None]:
        """Streaming synthesis.

        Azure streams the audio as it is generated, so the time to the first
        audio is one network round trip plus the first frames of synthesis,
        not the whole utterance.
        """
        if not self._initialized or self._pool is None:
            print("[Azure TTS] Not initialized")
            return
        if not text or not text.strip():
            return

        t0 = time.time()
        synthesizer = await self._pool.acquire()
        stream = None
        settled = False        # see synthesize()
        first_yielded = False
        try:
            stream, voice_name = await self._start_stream(
                synthesizer, text, voice, speed, language)

            async for frame in self._read_chunks(stream, chunk_size * 2):
                if not first_yielded:
                    print(f"[Azure TTS] First chunk ready in {(time.time() - t0) * 1000:.0f}ms "
                          f"(stream, voice={voice_name})")
                    first_yielded = True
                yield (frame, False)
            settled = True

            self._raise_if_cancelled(stream)

            if not first_yielded:
                print(f"[Azure TTS] Stream produced no audio after "
                      f"{(time.time() - t0) * 1000:.0f}ms (voice={voice_name})")
                return
            # Emit an empty final frame so the consumer sees is_final, matching
            # the Piper streaming path.
            yield (np.empty(0, dtype=np.int16), True)
            print(f"[Azure TTS] Stream completed in {(time.time() - t0) * 1000:.0f}ms")
        except Exception:
            settled = settled or stream is None
            raise
        finally:
            # A consumer that stops early (barge-in) closes this generator here
            # with Azure still synthesizing, also when it does so before the
            # first audio, while the start is still on its way. The synthesizer
            # is leased to this request alone, so stopping it frees the lane
            # for the *next* sentence, instead of making that sentence wait out
            # an utterance nobody is listening to. That is precisely the
            # sentence a barge-in produces.
            await self._pool.release(synthesizer, abandoned=not settled)

    def get_capabilities(self) -> ProviderCapabilities:
        """Report the configured voices and the languages they cover.

        Both gender maps are listed, not just the active one: the gender only
        decides the *default*, while an explicitly chosen voice is passed
        through to Azure unchanged.
        """
        voices = []
        seen = set()
        for gender, catalog in (('female', self._voices_female), ('male', self._voices_male)):
            for code in sorted(catalog):
                name = catalog[code]
                if name in seen:
                    continue
                seen.add(name)
                locale = self._voice_locale(name, code)
                # "en-US-JennyNeural" -> "Jenny (en-US, female)"
                short = name.split('-')[-1].removesuffix('Neural') if name.count('-') >= 2 else name
                voices.append(
                    VoiceInfo(
                        id=name,
                        display_name=f"{short} ({locale}, {gender})",
                        languages=[code],
                        default_language=code,
                    )
                )
        languages = sorted(set(self._voices_female) | set(self._voices_male))
        return ProviderCapabilities(
            voices=voices,
            languages=languages,
            default_voice=self._default_voice,
            supports_voice_selection=len(voices) > 1,
        )

    async def cleanup(self) -> None:
        """Clean up the Azure provider."""
        if self._pool is not None:
            self._pool.drain()
        self._pool = None
        self._initialized = False
        print("[Azure TTS] Cleanup completed")
