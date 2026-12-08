---
sidebar_position: 5
title: Azure AI Speech
description: Run speech recognition and synthesis on your own Azure AI Speech resource
---

# Azure AI Speech

STELLA can recognise and synthesise speech with [Azure AI Speech](https://learn.microsoft.com/azure/ai-services/speech-service/) instead of its local engines. It is a cloud service: it needs no GPU and no model weights, it is billed by Microsoft, and audio and text leave your infrastructure.

The two services are independent. `STT_PROVIDER=azure` selects it for recognition, `TTS_PROVIDER=azure` for synthesis, and either can be combined with a local engine on the other side.

:::warning You are responsible for the data
There is no shared key and no default region. Azure runs on **your own** Speech resource, in the region **you** choose. With `STT_PROVIDER=azure` the audio of every utterance is sent there; with `TTS_PROVIDER=azure` the text of every reply. Whether that is acceptable for your participants, and under which agreement, is yours to decide.
:::

---

## Setup

1. Create a Speech resource in the Azure portal and note its **key** and its **region** (for example `westeurope`).
2. Set the providers and the two credentials in your environment file:

   ```bash
   STT_PROVIDER=azure
   TTS_PROVIDER=azure
   AZURE_SPEECH_KEY=<the key of your Speech resource>
   AZURE_SPEECH_REGION=westeurope
   AZURE_STT_LOCALE=de-CH
   ```

   The setup wizard asks for both credentials as soon as either provider is `azure`, and does not accept an empty answer. With `STT_PROVIDER=azure` it also asks for `AZURE_STT_LOCALE`, the locale of sessions deployed with language "Auto" (see [Language](#language)).
3. Deploy as usual with `./scripts/start-k8s.sh`. The images are rebuilt for the new providers.

Both credentials are required and have no default. If one is missing, the deployment is refused before anything is applied, and the message names the missing variable. The key is stored in the `stella-ai-secrets` Secret (`azure-speech-key`), the region in the ConfigMap.

### The images

The Azure Speech SDK is proprietary, so it is **not** part of the default images (see [`NOTICE.md`](https://github.com/c4dhi/STELLA/blob/main/NOTICE.md)). It is installed only when an image is built for Azure:

```bash
docker build --build-arg STT_PROVIDER=azure -t stt-service ./stt-service
docker build --build-arg TTS_PROVIDER=azure -t tts-service ./tts-service
```

`start-k8s.sh` passes these build arguments from `STT_PROVIDER` and `TTS_PROVIDER`, so you only build by hand outside of it. An image that was built for another provider refuses to start on `azure` and says which build argument is missing.

### No fallback

Selecting Azure never falls back to a local engine. A service that cannot use Azure does not start, and an error from Azure during a conversation ends that request with the cause:

- a missing key or region, or an image without the SDK, stops the service at startup;
- a rejected key does not stop the service, because the key is not probed at startup. It shows as a failed request: on the first utterance (STT) or the first sentence (TTS);
- a recognition error aborts the session's STT stream with `INTERNAL` and the error text.

---

## Speech recognition

Turn-taking stays local. The Silero VAD and STELLA's turn machine decide when a participant starts and stops speaking, exactly as for the local engines, and they produce the interruption signals (`speech_started`, `speech_confirmed`, `speech_ended`). Azure only transcribes.

Audio is sent to Azure **only while a participant is speaking**: recognition starts when an utterance begins and stops when it ends. Silence between turns is neither sent nor billed.

The `VAD_*` settings and `BARGE_IN_MIN_SPEECH_MS` apply to Azure as they do to Whisper, except `VAD_MIN_SPEECH_MS`, which Azure does not read: there is no minimum length on STELLA's side, and Azure's answer decides whether a short sound was speech.

### Language

Azure recognises **one locale at a time**, and the STT service is shared by agents that may speak different languages. The locale is therefore decided per session:

- **A session with a declared language** is recognised in that language. An agent declares it with the deploy dialog's "Voice & Language" step, or its plan declares a `language`. `AZURE_SPEECH_LOCALE_MAP` turns the language into a locale, and is where you choose regional variants:

  ```bash
  AZURE_SPEECH_LOCALE_MAP=de=de-CH,en=en-GB,fr=fr-FR,it=it-IT
  ```

  A declared language the map does not list fails that session's stream, with a message that names the language.
- **A session without a declared language** ("Auto" in the deploy dialog, which is its default, and a plan without `language`) is recognised in `AZURE_STT_LOCALE`, which takes exactly one locale, for example `de-CH`. It never overrides a declared language. Because "Auto" is the default, `AZURE_STT_LOCALE` is **required** with `STT_PROVIDER=azure`: the setup wizard asks for it (suggesting `de-CH`), and the deployment is refused without it.
- **With neither**, which only happens when the service runs outside `start-k8s.sh`, the stream fails at the participant's first utterance, and the message names both ways out.

With "Auto", everyone in that session is recognised in the one fallback locale: a participant who speaks another language is transcribed as if they spoke the fallback language. To serve several languages, choose the language in the deploy dialog or in the plan.

Every final transcript reports the language it was recognised in.

:::note Why not automatic language detection?
Azure can identify the language among up to four candidates, and STELLA does not use it. Measured against a pinned locale on the same sentences: the first interim transcript arrived after 3 to 4 seconds instead of about 1, the final transcript arrived 0.4 to 0.6 seconds after the end of the turn instead of about 0.1, and a spoken one-word answer such as "Ja." returned nothing at all. Declare the language instead.
:::

### Settings

| Variable | Default | Description |
|----------|---------|-------------|
| `AZURE_SPEECH_LOCALE_MAP` | `de=de-DE,en=en-US,fr=fr-FR,it=it-IT` | Recognition locale per declared language |
| `AZURE_STT_LOCALE` | (none; the wizard suggests `de-CH`) | **Required with `STT_PROVIDER=azure`.** The one locale for sessions that declare no language ("Auto") |
| `AZURE_STT_FLUSH_BUDGET_MS` | `300` | How long the end of a turn waits for Azure's final transcript before it settles for the latest interim one |
| `AZURE_STT_CONFIDENCE_FLOOR` | `0.30` | A final transcript below this confidence, of which nothing was shown yet, is dropped as noise |
| `AZURE_STT_PROFANITY` | `raw` | `raw`, `masked` or `removed` |

---

## Speech synthesis

Azure synthesises with neural voices and streams the audio while it is still being generated, so the first audio does not wait for the whole sentence.

### Voices

One voice per language and gender is configured, and the language of each sentence picks the voice:

```bash
AZURE_TTS_LANGUAGE=de
AZURE_TTS_VOICE_GENDER=female
AZURE_TTS_VOICE_FEMALE=de=de-CH-LeniNeural,en=en-GB-AbbiNeural
AZURE_TTS_VOICE_MALE=de=de-CH-JanNeural,en=en-GB-RyanNeural
```

- `AZURE_TTS_VOICE_GENDER` chooses which of the two maps is the default.
- The deploy dialog's voice picker lists the voices of both maps. A voice chosen there is used exactly as named; a name Azure does not know fails the sentence instead of being replaced.
- `AZURE_TTS_LANGUAGE` is the language of a sentence that names none, and of one whose language has no configured voice. Agents normally send the language with every sentence, so this is a default, not a pin. It needs a voice in the default map; without one the service does not start.

Voice availability differs by region. The [voice gallery](https://speech.microsoft.com/portal/voicegallery) lists them.

### Settings

| Variable | Default | Description |
|----------|---------|-------------|
| `AZURE_TTS_LANGUAGE` | `en` | Language of a sentence that names none. Needs a voice in the default map |
| `AZURE_TTS_VOICE_GENDER` | `female` | `female` or `male`: the default voice map |
| `AZURE_TTS_VOICE_FEMALE` | `de=de-DE-SeraphinaMultilingualNeural,en=en-US-JennyNeural,fr=fr-FR-DeniseNeural,it=it-IT-ElsaNeural` | Female voice per language |
| `AZURE_TTS_VOICE_MALE` | `de=de-DE-ConradNeural,en=en-US-GuyNeural,fr=fr-FR-HenriNeural,it=it-IT-DiegoNeural` | Male voice per language |
| `AZURE_TTS_MAX_CONCURRENCY` | `4` | Sentences that may be synthesised at once. Further ones wait their turn |

---

## Costs

Microsoft bills the Speech resource, not STELLA:

- **Recognition** by the duration of the audio sent, which is the time participants actually speak.
- **Synthesis** by the number of characters spoken.

Silence costs nothing: audio is sent only while a participant speaks.

Nothing is sent to keep Azure warm. The local engines are kept warm with a short throwaway inference every few minutes and on each agent's `Warmup` call; the Azure providers declare that they are not kept warm, so the services skip both for them and answer `Warmup` without contacting Azure. `STELLA_MODEL_KEEP_WARM` changes nothing for Azure.

---

## Testing against your resource

Both services have a test tier that calls the real endpoint. It is off by default, needs the two credentials in the environment, and is billed (a few dozen short sentences):

```bash
cd stt-service && python -m pytest --azure-integration -m azure_integration -s
cd tts-service && python -m pytest --azure-integration -m azure_integration -s
```

Run the two suites separately: both services have a top-level `providers` package.
