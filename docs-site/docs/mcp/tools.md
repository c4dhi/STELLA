---
sidebar_position: 2
title: "MCP tool reference"
sidebar_label: "Tool reference"
---

# MCP tool reference

Every tool Stella's MCP server offers, with its scope, its inputs and what it returns. How to connect, the scopes and the limits are on [Connect an AI assistant](./index.md).

Conventions used on this page:

- An input marked *optional* can be left out. On an `…_update` tool, every field except the id is optional, and a field left out stays as it is.
- Ids are strings. Each id's description, as the assistant sees it, says which tool lists them.
- Each heading names the scope the tool needs: `mcp:read`, `mcp:write` or `mcp:delete`. A connection doesn't see the tools outside its scopes, and gets "tool not found" if it calls one by name — it was never registered for that connection. The `…_delete` tools need `mcp:delete`; read/write alone doesn't include it.
- On failure, every tool returns `{ "error": { "status", "message" } }` instead of the result shown here. `404` also means "not yours".
- A call with an unknown field, at the top level or nested inside one (e.g. a `connectorBindings` entry), is refused with an "Invalid arguments" error rather than having that field quietly dropped.

## Account

### `whoami` · `mcp:read`

Who this connection acts as.

**Inputs:** none.

**Returns:**
- `serverVersion`: the running backend's version, the same as `GET /version`, or `dev` outside a scripted deploy;
- `toolCount`: how many tools this connection is listed, after its scopes and the admin-only tools are taken into account;
- `userId`, `email`, `name`, `isSystemAdmin`, `projectRoles`, `scopes` and `connectedVia`. `connectedVia` is `{ app }` for a signed-in app, or `{ personalAccessToken }` with the token's id.

If the client's own tool list has a different length from `toolCount`, the list is stale. The server's instructions tell the assistant to ask the user to reconnect.

## Personas

Who the agent is: its system prompt, voice and language.

### `personas_list` · `mcp:read`

The user's personas plus the system defaults.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `name`, `description`, `icon`, `voice`, `language`, `isSystemDefault` and `updatedAt`, but not the system prompt or variables. System defaults have `isSystemDefault: true` and are read-only.

### `personas_get` · `mcp:read`

One persona in full.

**Inputs:** `personaId`.

**Returns:** the persona, including `systemPrompt` and `variables`.

### `personas_create` · `mcp:write`

Create a persona owned by the user.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–255 | Display name, e.g. "Grace" |
| `systemPrompt` | string, 1–20000 | Who the agent is. Used as written; `{{placeholders}}` aren't resolved here |
| `description` | string, ≤ 2000, *optional* | |
| `icon` | string, ≤ 16, *optional* | An emoji |
| `voice` | string, ≤ 128, *optional* | TTS voice id. Empty means the provider default |
| `language` | string, ≤ 16, *optional* | Fallback language when no plan sets one, e.g. `de` |
| `variables` | object of strings, *optional* | Values other prompts use as `{{persona.<key>}}` |

**Returns:** the new persona, as `personas_get` shows it.

### `personas_update` · `mcp:write`

Change a persona the user owns. System defaults can't be changed.

**Inputs:** `personaId`, plus any fields of `personas_create`.

**Returns:** the persona, as `personas_get` shows it.

### `personas_duplicate` · `mcp:write`

Copy a persona the user can see — their own, or a system default — into a new one they own, named "`<name>` (Copy)".

**Inputs:** `personaId`.

**Returns:** the new persona, as `personas_get` shows it.

### `personas_delete` · `mcp:delete`

Delete one of the user's own personas, as in the app. System defaults cannot be deleted, and nobody — a system admin included — can delete another user's persona.

**Inputs:** `personaId`.

**Returns:** `{ message }`.

## Plan templates

What happens in a conversation: states, tasks, transitions and deliverables. See [Plan structure](../plan-structure/index.md).

### `plan_templates_list` · `mcp:read`

The user's plan templates.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `name`, `description`, `defaultPersonaId` and `updatedAt`, but not the content.

### `plan_templates_get` · `mcp:read`

One plan template in full.

**Inputs:** `planId`.

**Returns:** the plan template, including `content`.

### `plan_templates_create` · `mcp:write`

Create a plan template owned by the user.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–255 | |
| `content` | object | The plan. Its content is checked like a plan saved in the Plan Builder. It must not contain `system_prompt` or `voice`, which belong to a persona |
| `description` | string, ≤ 2000, *optional* | |

**Returns:** the new plan template, as `plan_templates_get` shows it.

### `plan_templates_update` · `mcp:write`

Change a plan template the user owns.

**Inputs:** `planId`, plus any fields of `plan_templates_create`. A new `content` replaces the whole plan.

**Returns:** the plan template, as `plan_templates_get` shows it.

### `plan_templates_duplicate` · `mcp:write`

Copy a plan template the user owns into a new one, named "`<name>` (Copy)".

**Inputs:** `planId`.

**Returns:** the new plan template, as `plan_templates_get` shows it.

### `plan_templates_delete` · `mcp:delete`

Delete one of the user's own plan templates, as in the app. Nobody — a system admin included — can delete another user's.

**Inputs:** `planId`.

**Returns:** `{ message }`.

### `plan_templates_generate` · `mcp:write`

Draft a plan from a plain-language description, using the plan generator. Nothing is saved — pass the returned `content` to `plan_templates_create` to keep it.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `prompt` | string, 1–5000 | What the plan should accomplish |
| `context` | string, ≤ 500, *optional* | |

**Returns:** `{ content, suggestedName, suggestedDescription }`.

Answers `500` if the platform has no `OPENAI_PLAN_GENERATOR_API_KEY` configured — the generator is disabled, not refusing this particular request.

## Study surveys

Survey templates, sharing them with other users, a project's own copy, and images. See [Survey templates](../guides/survey-templates.md). Template writes check the content like the builder does. A survey document is `{ schemaVersion: 1, settings, pages }`; read one with `survey_templates_get` before writing one. `settings.retentionDays` (1 to 3650, or null) is the survey's retention, see [Consent, storage and deletion](../guides/survey-templates.md#consent-storage-and-deletion).

### `survey_templates_list` · `mcp:read`

The user's survey templates and those shared with them.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `name`, `description`, `version`, `myRole` (`owner`, `edit` or `use`), `owner` and `updatedAt`, but not the content.

### `survey_templates_get` · `mcp:read`

One survey template in full.

**Inputs:** `surveyTemplateId`.

**Returns:** the template, including `content`, `version` and `myRole`. For the owner, `shares` lists who it is shared with; for anyone else it is empty.

### `survey_templates_create` · `mcp:write`

Create a survey template owned by the user.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–255 | |
| `description` | string, ≤ 2000, *optional* | |
| `content` | object, *optional* | The survey. Left out, the template starts empty, with neutral settings |

**Returns:** the new template, as `survey_templates_get` shows it.

### `survey_templates_import_lss` · `mcp:write`

Create a survey template owned by the user from a LimeSurvey survey export (`.lss`, LimeSurvey 3 to 6), as **Import LimeSurvey file** does. See [Importing from LimeSurvey](../guides/survey-templates.md#importing-from-limesurvey) for how question types map.

**Inputs:** `lss`: the file's text (XML), at most 10 MB.

**Returns:** `template` (as `survey_templates_get` shows it) and `report`: `imported` (how many questions became components), `skipped` (`code`, `type`, `reason` per question left out) and `notes` (`code`, `note`: what changed on the way, such as a condition not imported). A file that isn't a LimeSurvey survey is refused with 400 and creates nothing.

### `survey_templates_update` · `mcp:write`

Change a survey template the user owns or can edit.

**Inputs:** `surveyTemplateId`, `baseVersion` (the `version` the change is based on), plus any fields of `survey_templates_create`. A new `content` replaces the whole survey.

**Returns:** the template, as `survey_templates_get` shows it. If someone saved since `baseVersion`, the call fails with `409`: get the template again and reapply the change.

### `survey_templates_duplicate` · `mcp:write`

Copy a survey template the user can see into a new one they own, named "`<name>` (Copy)".

**Inputs:** `surveyTemplateId`.

**Returns:** the new template, as `survey_templates_get` shows it.

### `survey_templates_delete` · `mcp:delete`

Delete a survey template. Only its owner can. Projects that use it keep their own copy.

**Inputs:** `surveyTemplateId`.

**Returns:** `{ message }`.

### `survey_template_shares_set` · `mcp:write`

Share a survey template the user owns with another STELLA user, or change their role.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `surveyTemplateId` | string | |
| `email` | string | The other user's exact email address |
| `role` | `EDIT` or `USE` | `EDIT` changes pages and components; `USE` uses and duplicates it, read-only |

**Returns:** the template, as `survey_templates_get` shows it.

### `survey_template_shares_delete` · `mcp:delete`

Remove a user's access to a survey template. The owner can remove anyone; a user can remove themself.

**Inputs:** `surveyTemplateId`, `userId` (from the template's `shares`).

**Returns:** `{ message }`.

### `project_survey_get` · `mcp:read`

The project's own copy of a survey.

**Inputs:** `projectId`.

**Returns:** `{ survey }`, or `{ survey: null }` when the project has none. The survey has `content`, `version`, `templateId`, `templateVersion`, `changes` (what the project changed relative to the template, by page or component) and `templateHasNewerVersion`.

### `project_survey_set` · `mcp:write`

Give the project its own copy of a survey template the user can use. It replaces any survey the project had. Later template edits never reach the copy.

**Inputs:** `projectId`, `surveyTemplateId`.

**Returns:** `{ survey }`, as `project_survey_get` shows it.

### `project_survey_update` · `mcp:write`

Change the project's copy. The template is untouched.

**Inputs:** `projectId`, `baseVersion`, `content`. `content` replaces the whole survey.

**Returns:** `{ survey }`. A stale `baseVersion` fails with `409`.

### `project_survey_pull_template` · `mcp:write`

Move the project's copy onto its template's current version, keeping the project's own changes.

**Inputs:** `projectId`, `baseVersion`.

**Returns:** the survey, plus `notCarriedOver`: the project's changes that couldn't be kept because the new version removed their page or component, each with `kind`, `id` and `reason`.

### `project_survey_save_as_template` · `mcp:write`

Save the project's copy as a new survey template owned by the user.

**Inputs:** `projectId`, `name`.

**Returns:** the new template, as `survey_templates_get` shows it.

### `project_survey_delete` · `mcp:delete`

Remove the survey from the project. Its template is untouched.

**Inputs:** `projectId`.

**Returns:** `{ message }`.

### `survey_results_get` · `mcp:read`

What participants did in one of the project's surveys, as the Survey results page shows it.

**Inputs:** `projectId`; optional `surveyId` (a copy from `surveys`, the public link's by default), `from` and `to` (ISO dates on when a participant started).

**Returns:** `surveys` (each copy with `id`, `scope`, `label` and `runs`), `overview` (opened, finished, sessions started and completed, median session length), `funnel` (rows with counts, plus how many finished after an early ending, were screened out, declined consent or left before the session), `sessionEndings`, `stopReasons` (the reason question's summary over those who ended early), `questions` (one summary per question: option counts; matrix rows with counts per point and mean; number and slider stats with bins; up to 100 free texts) `paramNames` (the URL parameters kept from panel links, such as `PROLIFIC_PID`) and `participants` (id, outcome, session ending and length, reason, last step, the funnel step where they stopped, kept `params` and `participantCode`).

### `survey_participant_get` · `mcp:read`

One participant's record.

**Inputs:** `projectId`, `participantId` (from `survey_results_get`'s `participants`).

**Returns:** `journey` (each step with its time, how long they spent on a page, and how a session ended), `answers` (by page, labelled as in the survey version they saw; `notShown` says a page was off their path or not reached yet) and `session` (`transcript`, `turns`, `agentErrors`), or `session: null` without a conversation.

### `project_survey_export_get` · `mcp:read`

One CSV row per participant: a pseudonymous id, where the run is and how it ended, the reason for stopping, session metrics, a transcript link, the panel id(s) kept from the link and the participant code if the survey shows one, then every question. A cell holds the label a participant would recognize, not its internal id; `project_survey_export_codebook_get` lists what each column means. Multiple choice is the chosen labels joined with `; `; an unanswered or unreached question is blank. A text cell that would otherwise read as a spreadsheet formula (starting with `=`, `+`, `-` or `@`) gets a leading `'`; a plain number is never prefixed. The file holds personal data when a panel id or participant code is kept.

**Inputs:** `projectId`.

**Returns:** `{ csv, rowCount }`.

### `project_survey_export_codebook_get` · `mcp:read`

Every column `project_survey_export_get` can produce, in the same order, with what it means. For a question column, `values` gives the `id=label` mapping behind each label the export would show.

**Inputs:** `projectId`.

**Returns:** `{ codebookCsv }`.

### `survey_participant_delete` · `mcp:delete`

Delete one participant in a project's survey, as **Delete** on their page does: their answers and journey, and their session with its transcript and invitation. If other participants share that session, it is kept and only this participant's survey record goes. Can't be undone.

**Inputs:** `projectId`, `participantId` (from `survey_results_get`'s `participants`).

**Returns:** `{ deleted: true, sessionDeleted }`, plus `sessionKept` saying why when the session was kept.

### `survey_images_upload` · `mcp:write`

Upload an image for an image component. Participants see it without logging in.

**Inputs:** exactly one of `dataBase64` (a PNG, JPEG, GIF or WebP file, base64-encoded) or `url` (fetched server-side; refused for a private/internal address). Either way, at most 5 MB, and the type is read from the file itself; SVG is refused.

**Returns:** `{ id, mimeType, sizeBytes, path }`. Put `id` in the component's `imageId`.

## Agent types and configurations

An agent configuration holds the pipeline settings for one agent type, as sparse overrides of that type's defaults.

### `agent_types_list` · `mcp:read`

The agent types on this platform.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `slug`, `name`, `description`, `icon`, `version` and `capabilities`.

### `agent_types_get` · `mcp:read`

One agent type with what a configuration for it can change.

**Inputs:** `agentTypeId`.

**Returns:** the agent type, including its pipeline schema (`configSchema`) and defaults.

### `tts_voices_list` · `mcp:read`

The voices and languages the active text-to-speech provider offers, as the deploy dialog shows them.

**Inputs:** none.

**Returns:** `{ provider, voices, languages, defaultVoice, supportsVoiceSelection }`. Each voice is `{ id, displayName, languages, defaultLanguage }`. Pass a voice's `id` as `TTS_VOICE` and a language as `STELLA_LANGUAGE` in `agents_deploy`'s `envVars`. `supportsVoiceSelection: false` means the provider has one voice and ignores `TTS_VOICE`. Empty lists mean the TTS service isn't reachable right now.

### `agent_configurations_list` · `mcp:read`

The user's agent configurations.

**Inputs:** `agentTypeId` *(optional)*, to list only those for one agent type.

**Returns:** `{ items }`. Each item has `id`, `name`, `description`, `agentTypeId`, `compatibility` and `updatedAt`, but not the overrides.

### `agent_configurations_get` · `mcp:read`

One agent configuration in full.

**Inputs:** `agentConfigurationId`.

**Returns:** the configuration, with its overrides, whether it is still compatible with its agent type, and `agentType` as `{ id, slug, name, icon }`.

### `agent_configurations_create` · `mcp:write`

Create a configuration for one agent type, owned by the user.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–255 | |
| `agentTypeId` | id | From `agent_types_list` |
| `configuration` | object | Sparse overrides of the agent type's defaults; see `agent_types_get` |
| `description` | string, ≤ 2000, *optional* | |

**Returns:** the new configuration, as `agent_configurations_get` shows it.

### `agent_configurations_update` · `mcp:write`

Change a configuration the user owns.

**Inputs:** `agentConfigurationId`, plus `name`, `description` or `configuration`, each *optional*. A new `configuration` replaces all overrides.

**Returns:** the configuration, as `agent_configurations_get` shows it.

### `agent_configurations_duplicate` · `mcp:write`

Copy a configuration the user owns into a new one, named "`<name>` (Copy)", for the same agent type.

**Inputs:** `agentConfigurationId`.

**Returns:** the new configuration, as `agent_configurations_get` shows it.

### `agent_configurations_delete` · `mcp:delete`

Delete one of the user's own agent configurations, as in the app. Nobody — a system admin included — can delete another user's.

**Inputs:** `agentConfigurationId`.

**Returns:** `{ message }`.

## Uploaded agents

A custom agent you upload, built and reviewed the same as one uploaded through the web app. Deleting one is admin-only and not available here.

### `agent_uploads_create` · `mcp:write`

Upload a custom agent package, packed here from its files instead of a `.zip` — same validation and the same 50MB size limit as the web upload. Starts a build and sets it pending review. Uploading an existing slug of your own with a higher `metadata.version` replaces it in place; another user's slug, or a built-in's, is refused.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `files` | array of `{ path, content }` | Must include `agent.yaml`. Text files only — this tool cannot carry binary assets |

**Returns:** `{ id, slug, name, version, validationStatus, replacedVersion, warnings }`. `replacedVersion` is the version this upload replaced, or `null` for a new agent.

### `agent_uploads_list` · `mcp:read`

The caller's own uploads.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `slug`, `name`, `description`, `icon`, `version`, `validationStatus`, `validationNotes`, `validatedAt`, `capabilities`, `defaultConfig`, `configSchema`, `pipelineSchema`, `requirements`, `createdAt`, `built`, `sdkVersion`, `sharedProjectIds` and `sdkProblem`.

### `agent_uploads_build` · `mcp:write`

Start a build of an uploaded agent from its stored package. The owner or a system admin may trigger it.

**Inputs:** `agentTypeId`.

**Returns:** `{ buildLogId, message }`.

### `agent_uploads_build_status` · `mcp:read`

The latest build of an uploaded agent, for whoever can see it in their library (its owner, a member of a project it is shared with, or a system admin).

**Inputs:** `agentTypeId`.

**Returns:** `{ build }`. `build` is `null` when the agent has never been built, otherwise its status, image name, error if any, and stored output.

### `agent_uploads_build_history` · `mcp:read`

Past builds of an uploaded agent, newest first. Same visibility as `agent_uploads_build_status`.

**Inputs:** `agentTypeId`.

**Returns:** `{ items }`.

### `agent_uploads_shares_get` · `mcp:read`

The projects a custom agent is shared with, and the projects its owner could share it with. Only the owner may see this — not a system admin, and not on a built-in.

**Inputs:** `agentTypeId`.

**Returns:** `{ projectIds, projects }`.

### `agent_uploads_shares_update` · `mcp:write`

Share a custom agent with exactly these projects, replacing the current set. Their members may then deploy it, but not change it. Only the owner may share it, and only with projects they are a member of.

**Inputs:** `agentTypeId`, `projectIds` (replaces the whole list).

**Returns:** `{ projectIds }`.

### `agent_uploads_delete` · `mcp:delete`

Delete an uploaded agent type the user owns; a system admin can delete anyone's, as in the app. Stops its running agents first, and removes its env var templates and agent configurations with it. Refused while a public project uses it or another user's agent of it still runs.

**Inputs:** `agentTypeId`.

**Returns:** `{ success, stoppedAgents }`.

## Projects and sessions

### `projects_list` · `mcp:read`

The projects the user is a member of.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `name`, `isOwner`, `isPublic`, `agentInactivityTimeoutMinutes`, `closeSessionWhenEmpty` (whether a session closes once everyone has left; `false` keeps it open), `showParticipantCodes`, `activeSessions`, `activeAgents`, `totalSessions` and `createdAt`.

### `projects_get` · `mcp:read`

One project: its settings, public setup, and its 10 most recent sessions with agent and participant counts. `sessions_list` has every session.

**Inputs:** `projectId`.

**Returns:** the project row, including its public setup fields (`isPublic`, `publicToken`, `publicAgentTypeId`, `publicVisualizerType`, `publicVisualizerLocked`, `publicMaxSessionDurationSeconds`, `publicWelcomeMessage`, `publicExpiresAt`, `publicEnabled`) and `sessions` (up to 10, newest first, each with `agentCount`/`participantCount`).

`publicAgentConfig`, when set, never carries raw plan content, pipeline config or env var values — the same rule `projects_public_update`'s input follows, applied to what this tool hands back. It comes back as `{ name, icon, agentConfigurationId, personaId, envVarTemplateId, connectorBindings, mode, availablePlanIds, hasPlan, hasPipelineConfig, envVarKeys }`: `hasPlan`/`hasPipelineConfig` say whether a plan or pipeline override is set, without its content, `envVarKeys` lists the env vars' names, never their values, and `mode`/`availablePlanIds` (absent = plan mode) say whether the public agent runs as a companion and which plans it may offer — by id, same as the input.

### `projects_stats` · `mcp:read`

Totals for a project.

**Inputs:** `projectId`.

**Returns:** `totalSessions`, `activeSessions`, `totalAgents`, `activeAgents`, `totalMessages`, `totalParticipants`.

### `project_metrics_get` · `mcp:read`

A fuller metrics snapshot than `projects_stats`: sessions and agents broken down by status, participants currently online, today's message count, and the project's agent type, plan template and public status.

**Inputs:** `projectId`.

**Returns:** `sessions` (`{ total, active, closed }`), `agents` (`{ total, running, starting, failed, stopped }`), `participants` (`{ total, online }`), `messages` (`{ total, todayCount }`), `project` (`{ name, agentType, agentTypeName, planTemplateName, isPublic, createdAt }`), `timestamp`.

### `projects_create` · `mcp:write`

Create a project, owned by the caller.

**Inputs:** `name` (string, 1–255), `agentInactivityTimeoutMinutes` (integer 1–1440 or `null`, *optional*; auto-stops an idle agent, `null` disables it), `closeSessionWhenEmpty` (boolean, *optional*; default `false`), `showParticipantCodes` (boolean, *optional*; default `false`; shows participants a code to copy into a survey: their name on completion, `t-<name>` at the time limit, `c-<name>` on a connection error, `f-<name>` for any other problem).

**Returns:** the new project, as `projects_get` shows it.

### `projects_update` · `mcp:write`

Change a project's name or its session settings.

**Inputs:** `projectId`, and the same fields as `projects_create`, all *optional*.

**Returns:** the project, as `projects_get` shows it.

### `projects_public_update` · `mcp:write`

Turn a project public or private, and configure the agent a visitor gets on the public link. Only the project owner may bind or move connectors on it; the deploy check runs against the owner when one is bound.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `projectId` | id | |
| `isPublic` | boolean | |
| `agentTypeId` | id, *optional* | Default: STELLA V2 |
| `name` | string, ≤ 255, *optional* | The public agent's display name; required the first time any field below is set |
| `icon` | string, ≤ 10, *optional* | One emoji |
| `agentConfigurationId` | id, *optional* | Also stores that configuration's pipeline settings, as the web setup does |
| `personaId` | id, *optional* | Default: the default persona |
| `envVarTemplateId` | id, *optional* | |
| `connectorBindings` | up to 20 of `{ connectorId, slot?, handle? }`, *optional* | As in `agents_deploy`, from the owner's own connectors or those shared with the project |
| `mode` | `"plan"` or `"companion"`, *optional* | Absent = follow a single plan. `"companion"` talks freely and offers `availablePlanIds` as activities |
| `availablePlanIds` | up to 20 ids, *optional* | Plans a companion may offer; refused unless `mode` is `"companion"` |
| `planTemplateId` | id or `null`, *optional* | The single plan the agent follows, stored as a copy of the template as it is now; `null` removes it. Refused with `mode: "companion"` |
| `envVars` | object of name → string, *optional* | The public agent's own env vars, added or overwritten by name on top of its env var template. Write-only: never returned, and redacted in the MCP audit log. An address (`format: url`, such as `CUSTOM_LLM_BASE_URL`) is refused with a 400 that names it, because a stored key is sent there; it goes in an env var template |
| `removeEnvVarKeys` | up to 100 names, *optional* | Env vars to remove from the public agent's own env vars |
| `visualizerType` | string, ≤ 50, *optional* | e.g. `sphere`, `face`, `galaxy`, `text` |
| `visualizerLocked` | boolean, *optional* | |
| `maxSessionDurationSeconds` | integer 60–7200 or `null`, *optional* | |
| `welcomeMessage` | string, ≤ 500, or `null`, *optional* | Text every participant sees on screen before their session starts; the agent doesn't say it. `null` or empty removes it |
| `expiresAt` | ISO 8601 time or `null`, *optional* | When the public link stops working; `null` keeps it open |
| `enabled` | boolean, *optional* | Pauses or resumes the public link without reconfiguring it |
| `surveyTemplateId` | id, *optional* | A survey template from `survey_templates_list`, put around every visitor's conversation the same way as `session_invitations_create`. The project gets its own copy; later template edits never reach it. Refused once the project already has survey runs. Like the other fields above, ignored when `isPublic` is `false` |

It takes no raw plan content or pipeline config: the plan comes from `planTemplateId` and the pipeline settings from `agentConfigurationId`, each checked as `plan_templates_get` and `agent_configurations_get` check them. The fields given are merged onto the project's existing public setup rather than replacing it, so a plan, pipeline overrides or env vars already set (from the web app, say) are kept across a call that only touches, for example, `name` or `enabled`. `envVars` merges the same way as `env_var_templates_update`'s `variables`: names not mentioned keep their stored value.

**Returns:** the updated project, as `projects_get` shows it.

### `projects_public_link_get` · `mcp:read`

The link anyone can open to join a public project.

**Inputs:** `projectId`.

**Returns:** `{ publicLink, isEnabled }`. `publicLink` is `null` when the project is not public.

### `project_collaborators_list` · `mcp:read`

The members of a project and anyone invited but not yet responded.

**Inputs:** `projectId`.

**Returns:** `{ collaborators, pendingInvitations }`. Each collaborator has `userId`, `email`, `name`, `role` (`OWNER` or `COLLABORATOR`) and `joinedAt`. Each pending invitation has `invitationId`, `email`, `name`, `status` (`PENDING`) and `invitedAt`.

### `project_collaborators_invite` · `mcp:write`

Invite a registered user to a project by email. Only the project owner can invite.

**Inputs:** `projectId`, `email`.

**Returns:** the invitation: `id`, `projectId`, `projectName`, `inviterId`, `inviterName`, `inviterEmail`, `inviteeId`, `inviteeName`, `inviteeEmail`, `status`, `createdAt`, `respondedAt`.

### `project_collaborators_remove` · `mcp:write`

Remove a collaborator from a project, and any invitation still pending for them. Only the project owner can remove, and the owner can't remove themself.

**Inputs:** `projectId`, `userId` (from `project_collaborators_list`).

**Returns:** the project's collaborators afterward, as `project_collaborators_list` shows it.

### `project_invitations_cancel` · `mcp:write`

Withdraw a pending invitation to collaborate on a project, and the invitee's inbox message about it. Only the project owner can cancel, and only while it is pending.

**Inputs:** `invitationId`, from `project_collaborators_list` (`pendingInvitations[].invitationId`).

**Returns:** `{ cancelled: true, id }`.

### `project_invitations_accept` · `mcp:write`

Accept a pending invitation sent to the caller and become a collaborator on the project. It shows up in `projects_list` at once.

**Inputs:** `invitationId`, from `user_messages_list` (`metadata.invitationId` of a project invitation message).

**Returns:** the invitation, with `status: ACCEPTED` and its `projectId`.

### `project_invitations_decline` · `mcp:write`

Decline a pending invitation sent to the caller.

**Inputs:** `invitationId`, from `user_messages_list` (`metadata.invitationId`).

**Returns:** `{ declined: true, id }`.

### `projects_delete` · `mcp:delete`

Delete a project the user owns; a system admin can delete any project. Other members can't, the same as in the app. Closes its live sessions and stops every running agent in it first, then removes it and everything under it: sessions, invitations, collaborators.

**Inputs:** `projectId`.

**Returns:** `{ message }`.

### `sessions_list` · `mcp:read`

The sessions in a project, newest first.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `projectId` | id | From `projects_list` |
| `status` | `ACTIVE`, `CLOSING` or `CLOSED`, *optional* | |
| `search` | string, *optional* | Matches the session or room name |
| `skip` | integer ≥ 0, *optional* | |
| `take` | integer 1–100, *optional* | |

**Returns:** `{ items, total, skip, take }`. Each item has these fields:

- `id`, `name`, `status`, `createdAt`, `closedAt`, `endReason` (why the server ended it: `completed`, `time_limit`, `closed_by_researcher` or `everyone_left`; null while it runs);
- `closeWhenEmpty` (the session's own setting for when everyone has left; `null` follows the project) and `keptOpenAt` (when everyone left and the session was kept open; cleared when somebody joins);
- `hasHumanParticipant`, `humanJoinedAt`, `humanLeftAt`, `firstAgentMessageAt`;
- `agentCount`, `participantCount`, `messageCount`.

### `sessions_get` · `mcp:read`

One session with its agents and the participants in it now.

**Inputs:** `sessionId`.

**Returns:**
- `id`, `projectId`, `name`, `status`, `createdAt`, `closedAt`, `endReason`;
- `agentSpawnMode`, `hasHumanParticipant`, `maxSessionDurationSeconds`, `messageCount`;
- `agents`, each as `agents_get` shows it;
- `participants`, each with `id`, `name` and `joinedAt`.

### `sessions_create` · `mcp:write`

Create an empty session in a project. Next, deploy an agent with `agents_deploy` and invite a participant with `session_invitations_create`.

**Inputs:** `projectId`, and `name` (string ≤ 255, *optional*).

**Returns:** the new session, as `sessions_get` shows it.

### `sessions_update` · `mcp:write`

Change a session's name, or whether it closes once everyone leaves.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `sessionId` | id | |
| `name` | string ≤ 255, *optional* | |
| `closeWhenEmpty` | boolean or `null`, *optional* | `true` closes the session, `false` keeps it open, `null` follows the project default |

**Returns:** the session, as `sessions_get` shows it.

### `sessions_close` · `mcp:write`

End a session. Its agents stop and nobody can join any more. The transcript stays readable. This can't be undone over MCP.

**Inputs:** `sessionId`.

**Returns:** the closed session, as `sessions_get` shows it.

### `session_transcript_get` · `mcp:read`

A session's messages in time order, one page at a time. Same filters as the session page.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `sessionId` | id | |
| `cursor` | string, *optional* | A previous page's `nextCursor`, to get the page before it |
| `limit` | integer 1–100, *optional* | Default 50 |
| `includeDebug` | boolean, *optional* | Legacy alias for `mode=full` |
| `includeMetadata` | boolean, *optional* | Adds each message's `metadata` |
| `includeDeliverables` | boolean, *optional* | Default `true`. Attaches deliverables collected within this page's own time span to the nearest message before them. One collected in the gap between two pages — after this page ends but before the next, unfetched one starts — is left off both, unless this is the newest or oldest page |
| `mode` | `transcript`, `verdicts`, `full` or `custom`, *optional* | `transcript` (default) is the chat only; `verdicts` adds expert/safety-check rows; `full` adds every agent-internal row; `custom` uses `types` |
| `types` | string[], *optional* | Explicit message types; implies `mode=custom` |

**Returns:** `{ items, hasMore, nextCursor }`. Each item has `id`, `timestamp`, `role`, `messageType` and `content`, plus `metadata` when `includeMetadata` is set and `collectedDeliverables` when a deliverable attributes to it.

### `session_transcript_types_get` · `mcp:read`

A session's transcript message types with how many of each, most common first. Pass one or more as `types` to `session_transcript_get` to filter to just those.

**Inputs:** `sessionId`.

**Returns:** `{ items }`, each `{ messageType, count }`.

### `session_state_get` · `mcp:read`

Where a session stands in its plan.

**Inputs:** `sessionId`.

**Returns:** `{ state }`: the current state, progress, turn counters, task status per state and the collected deliverables. `state` is `null` when the session never ran a plan.

### `session_monitoring_logs_get` · `mcp:read`

The message recorder's log lines for one session, as the session page's monitor view. Only what is still in the server's buffer.

**Inputs:** `sessionId`.

**Returns:** `{ logs: [{ timestamp, level, message, sessionId, data? }], total }`.

### `session_timeline_get` · `mcp:read`

Messages and room events (joins, leaves and similar) of a session, interleaved, newest first, one page at a time. `session_transcript_get` has only the messages, oldest first.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `sessionId` | id | |
| `skip` | integer ≥ 0, *optional* | |
| `take` | integer 1–100, *optional* | Default 50 |

**Returns:** `{ items, total }`. Each item is `{ type: "message", id, timestamp, role, messageType, content }` or `{ type: "event", id, timestamp, eventType, data }`.

### `session_participants_list` · `mcp:read`

Every participant who joined a session, including ones who left, newest first. `sessions_get` has only who is in it right now.

**Inputs:** `sessionId`.

**Returns:** `{ items }`, each `{ id, name, identity, joinedAt, leftAt, lastSeenAt }`.

### `session_participants_remove` · `mcp:write`

Remove a participant from a session: their access is revoked at once and they are marked as left. They stay in `session_participants_list`, and the transcript keeps what they said.

**Inputs:** `participantId`, from `session_participants_list`.

**Returns:** `{ message }`.

### `session_analytics_get` · `mcp:read`

Per-stage latency for one session's turns, with a summary across stages. Different from `session_state_get` (plan progress) and `session_transcript_get` (the messages themselves).

**Inputs:** `sessionId`.

**Returns:** `stages` (per-stage `count`, `mean_ms` and similar) and `summary`.

### `sessions_delete` · `mcp:delete`

Delete a session in one of the user's projects, as in the app. Stops its agents first, then removes it and everything in it: the transcript, participants and plan state. Different from `sessions_close`, which ends a session but keeps its transcript readable. A system admin has no more reach here than any member.

**Inputs:** `sessionId`.

**Returns:** `{ message }`.

## Invitations

The link a participant opens to join a session, without an account.

### `session_invitations_list` · `mcp:read`

A session's invitations, newest first.

**Inputs:** `sessionId`.

**Returns:** `{ items }`. Each item has these fields:

- `id`, `status`, `participantName`, `customMessage`;
- `visualizerType`, `visualizerLocked`, `maxSessionDurationSeconds`;
- `createdAt`, `expiresAt`, `acceptedAt`;
- `joinUrl`.

### `session_invitations_create` · `mcp:write`

Create the join link for an active session. A session has at most one open invitation: revoke it before making a new one.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `sessionId` | id | |
| `participantName` | string, *optional* | |
| `customMessage` | string, *optional* | Shown to the participant before they join |
| `visualizerType` | string, *optional* | e.g. `sphere`, `face`, `galaxy`, or `text` for the Text face (a text-only session when locked) |
| `visualizerLocked` | boolean, *optional* | |
| `expiresInHours` | number 1–8760, *optional* | |
| `maxSessionDurationSeconds` | number 60–7200, *optional* | Caps the conversation, counted from the agent's first message |
| `surveyTemplateId` | id, *optional* | A survey template from `survey_templates_list`. The invitation gets a fixed copy of the template as it is now, and the link opens the survey; the conversation is its session page (#1185) |

**Returns:** the invitation, as `session_invitations_list` shows each one, including its `joinUrl`.

### `session_invitations_revoke` · `mcp:write`

Make an open invitation link stop working. A participant who already joined stays.

**Inputs:** `invitationId`.

**Returns:** the revoked invitation, as `session_invitations_list` shows each one.

### `session_invitations_delete` · `mcp:delete`

Delete an invitation link for good, so it no longer shows in `session_invitations_list`. Only a link nobody has joined through can be deleted: one a participant joined through is refused, even after `session_participants_remove`, the same as in the app. `session_invitations_revoke` stops a link working and keeps it listed.

**Inputs:** `invitationId`.

**Returns:** `{ deleted: true, id }`.

## Env var templates

### `env_var_templates_list` · `mcp:read`

The user's env var templates, which hold the API keys an agent needs.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `name`, `description`, `variableKeys`, `agentTypeId`, `invalid` and `needsCheck`. The variables are listed by name only, **never their values**. A template only fits agents of its `agentTypeId`.

`invalid` maps each setting whose stored value does not fit its type or range to the reason, for example `{ "TTS_SPEED": "must be between 0.5 and 2" }`. `agents_deploy` refuses such a template until it is fixed in the app. `needsCheck` is `true` for a template that has not been saved since 1.6.0 made settings typed.

### `env_var_templates_get` · `mcp:read`

One env var template in full.

**Inputs:** `envVarTemplateId`.

**Returns:** the same fields as `env_var_templates_list`'s items, plus:

- `settings`: the stored value of each declared setting whose type is readable (`string`, `boolean`, `integer`, `number`, `enum`). Secrets, addresses (`format: url`) and custom variables still never show a value, only their name in `variableKeys`;
- `missingSecrets`: the env vars the agent type requires that the template doesn't hold yet, addresses (`format: url`) included. Optional secrets aren't listed; ask for them with `secret_requests_create` and `keys`;
- `pendingSecretRequest`: the open link for this template, as `{ secretRequestId, keys, expiresAt }`, or `null`. Its URL is shown only once, when the link is made; `secret_requests_create` makes a new one.

### `env_var_templates_duplicate` · `mcp:write`

Copy an env var template the user owns into a new one, named "`<name>` (Copy)", for the same `agentTypeId`. The variables themselves are carried over without being re-entered.

**Inputs:** `envVarTemplateId`.

**Returns:** the new template, as `env_var_templates_get` shows it.

### `env_var_templates_create` · `mcp:write`

Create a template holding the variables an agent type needs, scoped to exactly that `agentTypeId`. Secrets aren't sent here: the user enters them through the link the answer carries.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–255 | |
| `description` | string, ≤ 2000, *optional* | |
| `variables` | object, variable name to value, *optional* | Only settings the agent type declares with a non-secret type (`string`, `boolean`, `integer`, `number`, `enum`), except an address (`format: url`) |
| `agentTypeId` | id | A template is scoped to exactly one agent type; it can't be changed after creation |

Refused, saving nothing, when `variables` holds a secret: a declared secret, an address (`format: url`, because a stored key is sent there), an untyped setting or a custom variable. The error names them. Also refused, naming each one, when a value does not fit what the agent type declares for it.

**Returns:** the new template, as `env_var_templates_get` shows it, plus `secretRequest`: a [secret request link](#secret-requests) for the required env vars it still lacks, or `null`.

### `env_var_templates_update` · `mcp:write`

Change a template's name, description or variables.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `envVarTemplateId` | id | |
| `name` | string, 1–255, *optional* | |
| `description` | string, ≤ 2000, *optional* | |
| `variables` | object, variable name to value, *optional* | Adds or overwrites non-secret settings by name. An address (`format: url`) counts as a secret |
| `removeKeys` | array of strings, *optional* | Deletes any key by name, secrets included |

`variables` and `removeKeys` are merged onto the existing values, so untouched secrets keep their stored value. A call with a secret in `variables` is refused and saves nothing; its error carries `secretRequest`, a [link](#secret-requests) for exactly those keys. `agentTypeId` isn't here: it can't change after creation — duplicate the template under the desired type instead.

**Returns:** the template, as `env_var_templates_get` shows it.

### `env_var_templates_delete` · `mcp:delete`

Delete one of the user's own env var templates, as in the app. Nobody — a system admin included — can delete another user's.

**Inputs:** `envVarTemplateId`.

**Returns:** `{ message }`.

## Agents

### `agents_deploy` · `mcp:write`

Start an agent in an active session. Starting takes a while: poll `agents_get` until `status` is `RUNNING`. Refused in a session that is closing or closed. Also refused, naming each one, when the env var template holds a setting whose value does not fit its type or range.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `sessionId` | id | |
| `name` | string, 1–255 | |
| `icon` | string, ≤ 10, *optional* | One emoji |
| `agentTypeId` | id, *optional* | Default: STELLA V2 |
| `mode` | `plan` or `companion`, *optional* | Default: `plan` |
| `planId` | id, *optional* | The plan to follow in plan mode. Without one, the agent runs with no plan. Ignored in companion mode |
| `availablePlanIds` | up to 20 ids, *optional* | The plans companion mode offers as activities |
| `personaId` | id, *optional* | Default: the default persona |
| `agentConfigurationId` | id, *optional* | Required by the STELLA V2 agent type |
| `envVarTemplateId` | id, *optional* | The template holding the API keys the agent type needs |
| `connectorBindings` | up to 20 of `{ connectorId, slot?, handle? }`, *optional* | Outside MCP servers the agent may call, from `connectors_list` with the session's `projectId`. Every required connector slot of the agent type needs one, and each must have its token. The agent never receives their tokens |
| `envVars` | object of name → string, *optional* | Everyday settings for this deploy, on top of `envVarTemplateId`: only the optional, non-secret env vars the agent type declares (`agent_types_get`: `requirements.env.optional`), such as `TTS_VOICE` from `tts_voices_list` or `STELLA_LANGUAGE`, plus `STELLA_CONVERSATION_STARTS` (`agent` or `participant`: who opens the conversation), which every agent takes. A required variable, a `secret`-typed one, an address (`format: url`) or an undeclared name is refused with a 400 that names it; those go in an env var template |
| `secretRequestId` | id, *optional* | A deploy override from `secret_requests_create` with this `agentTypeId`, filled by the user. Its values override the template's for this deploy; a key it sets can't also be in `envVars`. One deploy uses it up; a refused deploy gives it back. Refused if it isn't filled in, or was filled more than an hour ago |

It takes no raw configuration and no secret env var values: secrets come from the env var template.

**Returns:** the agent, as `agents_get` shows it.

### `agents_get` · `mcp:read`

The status and health of one agent.

**Inputs:** `agentId` (from `sessions_get`).

**Returns:** these fields, and `podStatus` when it is known:

- `id`, `sessionId`, `name`, `icon`, `agentType`;
- `status`, `healthState`, `lastError`;
- `createdAt`, `stoppedAt`, `pausedAt`, `pauseReason`.

The deployment snapshot, the Kubernetes names and the env vars are left out.

### `agent_logs_get` · `mcp:read`

The last 100 lines of the agent's log.

**Inputs:** `agentId`.

**Returns:** `{ logs }`. It is empty once the agent's pod is gone.

### `agent_metrics_get` · `mcp:read`

Per-stage latency stats for every session of one agent type in a project over a date range, with outlier sessions (any stage over 2x the global p50) and a summary across stages.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `projectId` | id | |
| `agentTypeId` | id | From `agent_types_list` |
| `from` | ISO date, *optional* | Default 30 days ago |
| `to` | ISO date, *optional* | Default now |

**Returns:** `stages` (per-stage `count`, `mean_ms`, `p50_ms`, `p95_ms`, `min_ms`, `max_ms`), `outlierSessions`, `summary`.

### `agents_restart` · `mcp:write`

Restart an agent with the configuration it was deployed with. Its current turn is cut off. Refused in a session that is closing or closed.

**Inputs:** `agentId`.

**Returns:** the agent, as `agents_get` shows it.

### `agents_stop` · `mcp:write`

Stop an agent and remove its pod. The agent and its messages stay, and `agents_restart` brings it back.

**Inputs:** `agentId`.

**Returns:** the stopped agent, as `agents_get` shows it. Its `healthState` may still read `ready` ([#807](https://github.com/c4dhi/STELLA/issues/807)).

### `agents_delete` · `mcp:delete` · system admins only

Delete any agent for good: stops its pod if it still runs, then removes the agent. Different from `agents_stop`, which keeps the agent so `agents_restart` can bring it back. Anyone else gets "tool not found" calling it by name.

**Inputs:** `agentId`.

**Returns:** `{ message }`.

### `agent_metrics_timeline_get` · `mcp:read`

The raw latency points of one stage for an agent type in a project since a time, oldest first, as the agent metrics page's live chart.

**Inputs:** `projectId`, `agentTypeId`, `since` (ISO date, *optional*, default one hour ago), `stage` (*optional*, default `ttfab`; stage names as in `agent_metrics_get`).

**Returns:** `{ points: [{ timestamp, timing_ms, sessionId }] }`.

### `agent_metrics_stage_points_get` · `mcp:read`

Each session's average for one stage of an agent type in a project over a date range, as the metrics page's drill-down.

**Inputs:** `projectId`, `agentTypeId`, `stageName`, `from` and `to` (ISO dates, *optional*, default the last 30 days).

**Returns:** `{ points }`, one per session.

### `agent_metrics_plan_completion_list` · `mcp:read`

How far each session of an agent type in a project got through its plan over a date range, as the metrics page's plan-completion drill-down.

**Inputs:** `projectId`, `agentTypeId`, `from` and `to` (ISO dates, *optional*, default the last 30 days).

**Returns:** `{ sessions }`.

## Platform settings (system admins)

The platform-wide switches in Settings → Platform Defaults. Only a system admin sees these two tools; anyone else gets "tool not found" calling them by name — they were never registered for that connection.

### `platform_settings_get` · `mcp:read`

**Inputs:** none.

**Returns:** `agentReviewRequired`, `mcpEnabled`, `ttsPlayback` (`null` when no default is set).

### `platform_settings_update` · `mcp:write`

Change **Review uploaded agents**, the default **TTS playback** mode, or both. Send at least one.

- **Review uploaded agents:** while it is on (the default), no uploaded agent deploys until a system admin approves it, and unreviewed agents stop coming back on restart or wake. While it is off, a user can deploy their own upload as soon as it is built, and members of the projects they share it with can deploy it there.
- **TTS playback:** how agents play synthesized speech unless a deployment sets its own. It applies to agents deployed, restarted or woken afterwards; `null` clears it back to the agents' own default.

The MCP switch can only be changed in the UI, so an assistant can't turn off its own access.

**Inputs:**

| Name | Type | |
|---|---|---|
| `agentReviewRequired` | boolean | *optional* |
| `ttsPlayback` | `auto`, `stream`, `sentence` or `null` | *optional* |

**Returns:** the settings, as `platform_settings_get` shows them.

## Agent review (system admins)

Reviewing uploaded agents, as in Settings → Agent Review. Approving an agent lets its code run in the cluster, so only a system admin sees these four tools; anyone else gets "tool not found" calling them by name — they were never registered for that connection. Built-in agents are never reviewed.

### `agent_reviews_list` · `mcp:read`

Uploaded agents in one review state. Pending ones come oldest first, as a queue; approved and rejected ones newest first.

**Inputs:** `status` (`pending`, `approved` or `rejected`, *optional*, default `pending`).

**Returns:** `{ items }`. Each item has:

- `lastBuild`: the latest build, with `status` (`pending`, `building`, `success` or `failed`), `errorMessage`, `startedAt` and `completedAt`. It is `null` when the agent was never built.
- `id`, `slug`, `name`, `description`, `icon` and `version`.
- `authorName`, `authorEmail`, `resourceGpu` and `packageSize`.
- `validationStatus`, `validationNotes` and `validatedAt`.
- `createdAt`, `sdkVersion` and `capabilities`.
- `requirements`: what `agent.yaml` declares: `persona`, `plans`, `configurator`, `env` (`required`, `optional`), `connectors`, `client`, `configSchema`, `defaultConfig`, `resources` and `sdkMinVersion`. It is `null` when STELLA can't read the manifest, and `manifestError` then says why.
- `owner`: `id`, `email` and `name`.

### `agent_reviews_get` · `mcp:read`

Everything a reviewer looks at for one uploaded agent.

**Inputs:** `agentTypeId` (from `agent_reviews_list`).

**Returns:** the fields of a list item, plus `configSchema`, `defaultConfig`, `resourceCpu`, `resourceMemory`, `tags`, `sdkMinVersion`, `packageHash`, `imageUrl`, `validatedBy`, `updatedAt` and `buildLogs` (the five latest builds, newest first, shaped like `lastBuild`).

### `agent_reviews_approve` · `mcp:write`

Approve an uploaded agent, so it can deploy. An agent that was rejected can be approved after all; one that is already approved is refused with `400`.

**Inputs:**

| Name | Type | |
|---|---|---|
| `agentTypeId` | string | Required |
| `notes` | string | Optional. Shown to the uploader |

**Returns:** the agent, as `agent_reviews_get` shows it.

### `agent_reviews_reject` · `mcp:write`

Reject an uploaded agent, so it cannot deploy, also when it was approved before. One that is already rejected is refused with `400`.

**Inputs:**

| Name | Type | |
|---|---|---|
| `agentTypeId` | string | Required |
| `reason` | string | Required, not blank. Shown to the uploader |

**Returns:** the agent, as `agent_reviews_get` shows it.

## Admin (system admins)

Live platform metrics, user management and measured voice capacity, as in Settings → Admin. Only a system admin sees these six tools; anyone else gets "tool not found" calling one by name — it was never registered for their connection.

### `admin_dashboard_get` · `mcp:read`

A snapshot of the whole platform: participants, sessions, agents by state, and messages. The same numbers the admin dashboard streams live.

**Inputs:** none.

**Returns:** `timestamp`, `activeParticipants`, `totalParticipants`, `activeSessions`, `totalSessions`, `runningAgents`, `startingAgents`, `failedAgents`, `pausedAgents`, `stoppedAgents`, `totalAgents`, `totalMessages`, `messagesToday`, `sessionsWithTimeout`.

### `admin_users_list` · `mcp:read`

Every registered user, newest first.

**Inputs:** `page` (*optional*, default 1), `limit` (*optional*, default 50, max 200).

**Returns:** `{ users, total, page, totalPages }`. Each user has `id`, `email`, `name`, `verified`, `isSystemAdmin`, `createdAt`, `projectCount`.

### `admin_users_verify` · `mcp:write`

Mark a user's account verified.

**Inputs:** `userId` (from `admin_users_list`).

**Returns:** the user, as `admin_users_list` shows one.

### `admin_users_set_admin` · `mcp:write`

Grant or revoke system admin on a user. An admin can revoke their own.

**Inputs:** `userId` (from `admin_users_list`), `isAdmin` (boolean).

**Returns:** the user, as `admin_users_list` shows one.

### `admin_monitoring_status_get` · `mcp:read`

Every active or closing session on the platform with its room and whether the message recorder follows it, as `GET /monitoring/status`.

**Inputs:** none. **Returns:** the status object as REST returns it.

### `admin_sessions_list` · `mcp:read`

The 200 newest sessions across every project, with status and live figures, as the admin dashboard's session list.

**Inputs:** none. **Returns:** `{ items }`.

### `admin_session_activity_get` · `mcp:read`

Sessions per day over the last 90 days, as the admin dashboard's activity grid.

**Inputs:** none. **Returns:** `{ items }`, one per day.

### `admin_server_metrics_get` · `mcp:read`

CPU, memory and GPU of the server right now: one frame of the admin dashboard's live view.

**Inputs:** none. **Returns:** the metrics object.

### `admin_usage_history_get` · `mcp:read`

Daily usage figures, as the admin dashboard's bar charts.

**Inputs:** `days` (integer 1–365, *optional*, default 30; the dashboard offers 7, 30 and 90). **Returns:** `{ items }`, one per day.

### `admin_capacity_get` · `mcp:read`

The newest load-test result for each environment + GPU pair: the most simultaneous conversations that kept the voice fluent, from a real run, never computed.

**Inputs:** none.

**Returns:** `{ items }`. Each item has `id`, `measuredAt`, `gpuName`, `gpuMemoryMb`, `environment`, `sttProvider`, `ttsProvider`, `gitRevision`, `maxSessions`, `limitedBy`, `reachedTopLevel`, `durationSeconds`, `criteria`, `levels`.

### `admin_capacity_record` · `mcp:write`

Record one finished load-test run. Normally posted by `scripts/load-test/load_test.py` itself; this tool's fields match that script's JSON output exactly.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `measuredAt` | ISO datetime | |
| `gpuName` | string, ≤ 200 | |
| `gpuMemoryMb` | integer ≥ 0, *optional*, nullable | |
| `sttProvider` | string, ≤ 100, *optional* | |
| `ttsProvider` | string, ≤ 100, *optional* | |
| `environment` | string, ≤ 100 | e.g. "development" or "production" |
| `gitRevision` | string, ≤ 64, *optional* | |
| `maxSessions` | integer ≥ 0 | Highest simultaneous session count that kept the voice fluent |
| `limitedBy` | array of strings | Why the next level failed; empty when the top level passed |
| `reachedTopLevel` | boolean | True when even the highest level tried passed |
| `durationSeconds` | integer ≥ 1 | |
| `criteria` | object | |
| `levels` | array of objects | |

**Returns:** the recorded measurement, as `admin_capacity_get` shows one.

## Connectors

Outside MCP servers that agents call through STELLA, for example an interview-question server. The token stays in STELLA: agents only get the tools. See [Connectors](../agent-sdk/connectors.md) for how an agent uses them.

### `connectors_list` · `mcp:read`

The user's own connectors. With `projectId`: the connectors that can be bound to an agent in that project, the user's own plus those other members shared with it.

**Inputs:** `projectId` (from `projects_list`, *optional*).

**Returns:** `{ items }`. Each item has `id`, `name`, `handle`, `url`, `status` (`untested`, `ok` or `error`) and `tools`. Without `projectId`, items also have `authType`, `hasCredential`, `lastError`, `lastCheckedAt`, `serverInfo` and `sharedWith`. With it, they have `owned` and `ownerName`. No token is ever returned.

### `connectors_get` · `mcp:read`

One of the user's own connectors.

**Inputs:** `connectorId`.

**Returns:** the connector, as `connectors_list` shows each one without `projectId`.

### `connectors_create` · `mcp:write`

Add an outside MCP server. Run `connectors_test` next. Private and cluster-internal addresses are refused.

**Inputs:**

| Input | Type | Notes |
|---|---|---|
| `name` | string, 1–100 | e.g. "ELIAS interview questions" |
| `icon` | string, ≤ 32, *optional* | An emoji for its card, e.g. "🔌" |
| `description` | string, ≤ 500, *optional* | What it is for, in the user's words. Shown on its card and in the deploy wizard. An empty string clears it |
| `handle` | lowercase letters, digits, hyphens, ≤ 40 | How agents address it. Unique per user |
| `url` | string, ≤ 2048 | The MCP endpoint (Streamable HTTP). A trailing slash and `//` are cleaned up |
| `authType` | `bearer` or `none`, *optional* | Default `bearer` |
| `token` | — | Don't send it: a call with a token is refused and saves nothing |

A bearer connector starts without its token (`awaitingToken: true`). It can't be tested or bound until the user has entered the token through the link.

**Returns:** the connector, as `connectors_get` shows it, plus `secretRequest`: a [secret request link](#secret-requests) for the token, or `null` for `authType: none`.

### `connectors_update` · `mcp:write`

Change a connector the user owns. A call with a `token` is refused and saves nothing; its error carries `secretRequest`, a [link](#secret-requests) where the user enters the new token. Changing `url` or `authType` resets the status to `untested`; changing `icon` or `description` does not. Switching to `bearer` without a stored token answers with a link for it.

**Inputs:** `connectorId`, and any of the fields of `connectors_create`.

**Returns:** the connector, as `connectors_get` shows it.

### `connectors_test` · `mcp:write`

Connect with the stored token (MCP `initialize` and `tools/list`) and store the result as the connector's status and tool list.

**Inputs:** `connectorId`.

**Returns:** `{ ok, errorCode?, error?, connector }`. `errorCode` is one of `unauthorized`, `unreachable`, `timeout`, `redirect`, `blocked_host` or `protocol`.

### `connector_tools_call` · `mcp:write`

Run one tool of a connector the user owns, with the stored token, as the connector page's **Try it** does. The call can change things on the outside server, so clients ask before running it. It shows up in `connector_calls_list` and in the connector's own call log.

**Inputs:** `connectorId`, `tool` (the tool's name, from `connectors_get` → `tools`, filled by the last `connectors_test`), `arguments` (object, *optional*, as the tool's `inputSchema` describes them).

**Returns:** `{ ok, isError, content, structuredContent?, errorCode?, error?, durationMs }`. A failed connection gives `ok: false` with `errorCode` and `error`; a tool that ran but reported an error gives `isError: true`.

### `connector_calls_list` · `mcp:read`

The latest calls of a connector the user owns, newest first, as on the connector page: tests, `connector_tools_call` and agents' tool calls.

**Inputs:** `connectorId`, `limit` (integer 1–50, *optional*, default 20).

**Returns:** `{ items }`, each `{ id, operation, tool, success, errorCode, durationMs, createdAt, agentName }`. Never the arguments or the token.

### `connector_shares_set` · `mcp:write`

Replace the set of projects a connector the user owns is shared with. `[]` unshares it everywhere. Only projects the user is a member of.

Members of those projects can bind the connector to their agents. The agents call it with the owner's token, and the audit log names the owner. Members never see the token and can't change the connector. Unsharing stops their agents' calls at once.

**Inputs:** `connectorId`, `projectIds` (up to 100, from `projects_list`).

**Returns:** the connector, as `connectors_get` shows it.

### `connectors_delete` · `mcp:delete`

Delete a connector the user owns, with its token and its shares. Agents already running with it can no longer call it, and a deploy that binds it is refused.

**Inputs:** `connectorId`.

**Returns:** `{ deleted: true, id }`.

## Inbox

### `user_messages_list` · `mcp:read`

The caller's own inbox (project invitations and similar notifications), newest first.

**Inputs:** `page` (integer ≥ 1, *optional*, default 1), `limit` (integer 1–100, *optional*, default 20).

**Returns:** `{ messages, total, page, limit, totalPages }`. Each message has `id`, `type`, `title`, `body`, `read`, `createdAt`, `relatedEntityId`, `relatedEntityType` and a `metadata` object that depends on the type.

### `user_messages_unread_count_get` · `mcp:read`

The caller's number of unread inbox messages.

**Inputs:** none.

**Returns:** `{ count }`.

### `user_messages_mark_read` · `mcp:write`

Mark one of the caller's own inbox messages as read.

**Inputs:** `messageId`, from `user_messages_list`.

**Returns:** the message, as `user_messages_list` shows it, with `read: true`.

### `user_messages_delete` · `mcp:delete`

Delete one of the caller's own inbox messages. Deleting a project invitation's message doesn't answer the invitation: use `project_invitations_accept` or `project_invitations_decline` for that.

**Inputs:** `messageId`, from `user_messages_list`.

**Returns:** `{ deleted: true, id }`.

## Secret requests

How a secret reaches STELLA from an assistant without passing through the chat. See [Secrets](./index.md#secrets) for the whole flow.

### `secret_requests_create` · `mcp:write`

A one-time link where the user enters secrets in STELLA.

**Inputs:** exactly one of the targets, and `keys` where it applies:

| Input | Type | Notes |
|---|---|---|
| `envVarTemplateId` | id, *optional* | Keys of a template the user owns |
| `connectorId` | id, *optional* | The token of a bearer connector the user owns |
| `agentTypeId` | id, *optional* | Env var overrides for one `agents_deploy` of this agent type |
| `keys` | up to 50 env var names, *optional* | For a template: default, the required env vars it lacks. Required for a deploy override, and only env vars the agent type declares. Not for a connector |

A new link for the same template or connector replaces the open one.

**Returns:**

- `secretRequestId`;
- `url`: the STELLA page to give the user. It needs their login, works for them only, and lets them type the values or drop a `.env` file;
- `uploadCommand`: the same link as a `curl` command that uploads a `.env` file straight from the user's disk. For a connector with a file of several keys, add `?key=NAME`, the key that holds the token;
- `keys`, `expiresAt` and `howTo`.

Either way the link works once, within 10 minutes. The upload's answer, like every tool, names keys and never a value.

### `secret_requests_get` · `mcp:read`

Whether the user has filled a link yet.

**Inputs:** `secretRequestId`.

**Returns:** `secretRequestId`, `kind` (`template`, `connector` or `deploy`), its target id, `keys`, `state` (`pending`, `filled`, `used` once a deploy took it, `expired` or `cancelled` once a newer link replaced it), `expiresAt`, `filledAt`, `filledVia` (`browser` or `upload`) and `keysSet`. Never a value.
