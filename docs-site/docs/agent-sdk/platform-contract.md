---
sidebar_position: 10
title: "📜 Platform Contract"
---

# 📜 Platform Contract

An agent is its `agent.yaml` plus code written against the SDK. STELLA needs no code of its own per agent, and the agent needs to know nothing about STELLA beyond the SDK. This page lists what the SDK gives an agent for that (stella-ai-agent-sdk 0.10 and later).

## Identity

The agent registers under the `AGENT_TYPE` and `AGENT_VERSION` that STELLA sets on the pod: the slug and version from `agent.yaml`. Don't set `_agent_type` yourself. If the type doesn't match the slug STELLA deployed, registration fails with "No pending session". Outside STELLA, the type falls back to the class name.

The SDK also reports its own version (`self.sdk_version`) when it registers, so STELLA can refuse agents built with an SDK older than it supports.

## Session config

`self.session` is `AGENT_CONFIG`, typed (`SessionConfig`). The first five fields are the platform keys STELLA sets (`PLATFORM_CONFIG_KEYS` in `src/agents/deploy-request.ts`). Every other key comes from the agent's own `defaultConfig`, unchanged: a deployment has no per-agent settings, and what a deployer chooses reaches the agent as an env var.

| Field | What it is |
|-------|------------|
| `persona` | The deployed Persona (`name`, `system_prompt`, `voice`, `language`, `variables`, …), also as `self.persona` |
| `mode` | `"companion"`, or `None`/`"plan"` to follow a plan |
| `plan` | The plan to follow, also as `self.plan` (inline plans only) |
| `available_plans` | Companion mode: the activities it may offer |
| `pipeline_config` | The Agent Configurator's saved configuration |
| `config` | The agent's own `defaultConfig` from `agent.yaml`. A deployment can't change it: whatever the deploying user chooses reaches the agent as an env var (see `env` in the manifest) |

Connectors aren't part of `AGENT_CONFIG`; list them with `await self.connectors.list()`.

```python
async def on_session_start(self, session_id, config):
    await super().on_session_start(session_id, config)   # parses self.session
    project = os.environ["EXAMPLE_PROJECT_ID"]        # declared under env.required
    greeting_name = self.persona.name if self.persona else "there"
```

`on_session_start` still receives the plain dict. A platform key that doesn't fit is logged as a warning and ignored, so one bad value never stops the agent from starting. The JSON Schema is in `agents/stella-ai-agent-sdk/contracts/agent-session-config.schema.json`.

## Plans: `self.plan_runtime`

To follow a plan, use the plan runtime instead of building a `StateMachineClient` yourself. It is opt-in: nothing connects until you call `start()`.

```python
if self.plan or self.session.is_companion:
    await self.plan_runtime.start(self.plan)       # connect, load the plan, build tools
    registry = self.plan_runtime.tools             # ToolRegistry with the state machine tools
    sm = self.plan_runtime.client                  # StateMachineClient for this session
```

The address comes from `STATE_MACHINE_ADDRESS`, which STELLA sets on every pod. Set `self.state_machine_address` to override it. `run_agent_from_env` closes the connection at teardown. Your own tools go on the same registry.

### What the agent can do: capabilities

STELLA works out what the agent can do for the person right now from what the session really has, so the agent can say plainly what it can and cannot do. Nothing is written by hand.

| Mode | What is listed |
|------|----------------|
| `plan` | `follow_plan`: the plan, its current state and what is still open in it. |
| `activity` | A companion inside an activity: `follow_plan` for the activity, and `leave_activity`. |
| `companion` | A companion between activities: each activity on offer (`activity.<id>`) and `go_to_sleep`. |

Connector tools (`<handle>.<tool>`, kind `tool`) are added in `plan` and `companion` mode only when the manifest declares the agent calls them there (`features.connectorTools.modes`), and only for connectors the agent may still use. General knowledge is never on the list; an agent adds such entries from its own configuration.

Fetch it once per turn together with the state, so it costs no extra round trip:

```python
sm = self.plan_runtime.client
state = await sm.get_full_state(include_capabilities=True)   # None between activities
caps = sm.capabilities   # {"mode": "companion", "capabilities": [{"id", "kind", "title", "description"}, ...]}
```

`sm.capabilities` is filled even when `get_full_state` returns `None` because no plan is loaded. `await sm.get_capabilities()` fetches the list on its own. Both need SDK 0.11.0 or later and STELLA 2.1.0. Titles and descriptions of connector tools come from the outside server: they are cut to one line of at most 240 characters, but treat them as data, not instructions.

## Agents that drive their own loop

| Call | What it does |
|------|--------------|
| `await self.wait_for_participant(timeout=None)` | For agents that speak first; deploy them with [`STELLA_CONVERSATION_STARTS=agent`](../architecture/environment-variables.md#who-starts-the-conversation), so the participant's chat waits for the opening. Returns when the session should start, with the identity that started it. Two things start it: a session participant joins (`participant-*`: an invitation link, a public project or a manual registration), or anyone else in the room, such as an organiser testing from the session page, sends a chat message or says something. An organiser who only opens the session page does not start it. The message that starts it is the trigger: it is taken off the queue and not handed to `audio_in()` as a reply |
| `self.session_participants()` | The session's participants in the room now (`is_session_participant`, prefix `SESSION_PARTICIPANT_PREFIX`) |
| `self.human_participants()` | Everyone in the room now who is not an agent or service, organisers included (`is_human_participant`) |
| `await self.publish_progress(progress)` | Sends the task panel state outside a turn. The SDK re-sends it to anyone who joins later |
| `await self.complete_session(reason)` | Waits for speech to finish, shows the completion overlay, and stops the loop |
| `self.record_message_processed()` | Counts a handled message for health reporting |

## The screen and the agent

Beyond speech and chat text, the user's screen and the agent send each other named messages, declared in the manifest's [`client` block](./agent-manifest.md#the-client-channel). STELLA passes the declaration to the pod as `STELLA_CLIENT_CHANNEL`, and the SDK refuses anything else.

| Direction | Envelope | In the agent |
|------|------|------|
| Screen → agent | `{"type": "client_event", "data": {"event": name, "request_id"?: id, ...data}}` | `on_client_event(session_id, event, data)`. `data` is checked against the declared schema first. What it returns is the reply; an exception is an error reply |
| Agent → screen (reply) | `{"type": "client_event_reply", "data": {"request_id", "event", "ok", "data" or "error", "agent_id"}}` | Sent by the SDK, only for an event that carried a `request_id` |
| Agent → screen | `{"type": "agent_command", "data": {"command": name, ...data}}` | `await self.send_client_command(name, **data)`, or yield `AgentOutput.client_command` inside a turn. An undeclared command raises `ValueError` |

The SDK connects the channel itself, so an agent with its own `run_audio_loop` gets events too. Every event, reply and command is kept in the session history.

### Voice or text: `stella.interaction_mode`

The participant picks a face in the face gallery. The Text face is the text interface; every other face is voice (their chat drawer is only a fallback for typing next to speech). On each switch, and whenever an agent is already in the room or joins afterward, the screen sends `stella.interaction_mode` with `{"mode": "voice" | "text"}` — the room's real current mode, not only "text" — and the SDK handles it for every agent. The mode is one value for the whole agent, not one per participant, so only a participant's own screen sends it: an organiser testing a session (`SessionView.tsx`, `PeerTransport.ts`) does not, on purpose, so looking at a running text-only session can never switch it to voice for the participant. Organisers set it per invitation; see [Text sessions](../guides/text-sessions.md).

- **text:** replies are published as text only. Nothing is synthesised, nothing waits for playback, and anything still playing stops. Speech from the microphone is not a turn (the screen also turns the microphone off); typed messages are.
- **voice:** the agent speaks and listens again. The text-to-speech and speech-to-text connections stay open the whole time, so the switch takes effect on the next line.

The participant's screen also carries the mode as its own LiveKit participant attribute, `stella.interaction_mode` (`"voice"` or `"text"`). The join token sets it to the face the invitation opens on, and the screen updates it on every switch. Unlike the event, an attribute can't arrive late or get lost: it is part of the participant from the moment they join. The SDK applies it when a session participant (`participant-*`) joins, when one of them changes it, and to anyone already in the room when the pipeline starts, so an agent that speaks first (`wait_for_participant`, a plan's `on_participant_join` message, a wake) knows the mode before its opening line (#1168). An organiser's attribute is never read. If any session participant is on text, the agent is on text.

Before the first spoken line, if nothing has reported the mode yet (no attribute, no announcement and no spawn-time `interaction_mode`) and a session participant is in the room, the line waits up to 2 s for the screen's announcement and then goes on in the mode it has. With only an organiser in the room it doesn't wait.

No agent code is needed: `speak()`, `speak_line()` and the sentence queue all follow the mode. `self.audio.interaction_mode` tells an agent which one is on.

A deployment into a session whose invitation is locked to the Text face also sets the mode at spawn, before anything else runs: `AGENT_CONFIG` carries `interaction_mode: "text"` (a user setting, not a platform key — it isn't in `PLATFORM_CONFIG_KEYS`, since STELLA computes it from the session, not from what a deployer chooses), and the SDK applies it the moment the pipeline exists, ahead of the screen's own `stella.interaction_mode` for that same join (#1016). The agent still starts in voice, as always, for any other deployment, and the switch above is still what moves it for the rest of the session.

### Whether the agent speaks: `stella.speech`

The other way round, the SDK tells the screen whether the agent speaks at all. Once it is ready, and again to everyone who joins later, it sends the command `stella.speech` with `{"enabled": true | false}`, which is false when the agent runs with `TTS_ENABLED=false`. With nothing spoken, no speech progress ever arrives, so the screen fires a reply's state and emotion cues (a `[sleep]` after a goodbye, for example) once the reply's text is in, as it does on the text interface. No agent code is needed, and no manifest declares it.

## When the session ends

When the time cap runs out or the organiser ends the session, the SDK asks the agent what to do with `session_end_mode()`:

| Mode | What happens |
|------|--------------|
| `farewell` (default) | The SDK speaks the plan's farewell, or a built-in goodbye. `on_session_ending` is **not** called |
| `wrap_up` | The SDK calls `on_session_ending(session_id, reason, deadline_ms)` while the room is still live. What it yields is spoken; if it yields nothing, the farewell is spoken instead |
| `silent` | The session just closes |

By default `session_end_mode()` reads the `SESSION_END_MODE` env var. An agent with work to do at a real session end overrides it and returns `wrap_up`; otherwise its `on_session_ending` never runs. Stella Light overrides it to read its Configurator's `interrupt_handler` node instead.

`on_session_end` runs on every teardown, including an auto-pause, so it is the place to flush, not to finish.

## Environment variables the SDK owns

The voice pipeline's tuning variables (`INTERRUPT_MODE`, `TRANSCRIPT_DEBOUNCE_MS`, `BARGE_IN_*`, `STELLA_LANGUAGE`, `TTS_*`, `STELLA_TTS_*`, `STELLA_TELEPROMPTER_ENABLED`, `STELLA_EMOTION_TAGS_ENABLED`), `SESSION_END_MODE` and the language model settings (`LLM_PROVIDER`, `CUSTOM_LLM_*`; see [Custom LLM](../architecture/environment-variables.md#custom-llm)) belong to the SDK. The SDK declares them once, with their defaults, in `stella_agent_sdk.platform_env`. They are exported as `contracts/sdk-platform-env.json`, which STELLA merges with what a manifest declares. An agent's `agent.yaml` only needs to declare its own variables.
