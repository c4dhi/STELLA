---
sidebar_position: 1
title: "MCP: connect an AI assistant"
sidebar_label: "Connect an AI assistant"
---

# MCP: connect an AI assistant

Since 1.5.0, Stella has an [MCP](https://modelcontextprotocol.io/) server. An AI assistant such as Claude, ChatGPT or Claude Code can connect to your Stella account. It can then build personas, plan templates and agent configurations, set up and run sessions, and read transcripts, in the same projects you can reach yourself.

## Switch it on

MCP is **off** after installing or upgrading. While it is off, `/mcp` and its sign-in pages answer 404 and no token works.

A system admin switches it on for the whole platform in **Settings → Platform Defaults**. Switching it off again stops every connection and token immediately.

## Connect

Every user finds their connector address and step-by-step instructions in **Settings → MCP Access**. The address is the backend's public URL followed by `/mcp`, for example `https://backend.stella.example.org/mcp`.

Claude and ChatGPT reach Stella from their own servers, so the address must be public HTTPS. It is built from `PUBLIC_API_URL`, and the sign-in page from `PUBLIC_FRONTEND_URL`, so both must be the addresses the outside world reaches. Claude Code running on the same machine can also use a local address.

### Sign in with Stella (Claude, ChatGPT, Claude Code)

1. Add Stella as a custom connector in the app, with the connector address as its URL. In Claude this is **Settings → Connectors → Add custom connector**. ChatGPT needs **Developer mode** under Apps & Connectors, with OAuth as the authentication. In Claude Code, run `claude mcp add --transport http stella <connector address>`, then `/mcp` → **stella** → **Authenticate**.
2. A Stella page opens. Sign in and allow **read**, **read/write** or **read/write/delete** access. Read/write is chosen until you pick another.
3. The app now has its own tokens. It appears under **Connected apps** in Settings → MCP Access, where you can disconnect it.

Access tokens last an hour and renew themselves. A connection that goes unused for 30 days ends, and the app has to sign in again. A replayed or stolen refresh token also ends the connection.

### Personal access tokens (scripts)

For scripts and tools that can't sign in, create a personal access token in Settings → MCP Access:

- read, read/write or read/write/delete access (read/write by default);
- valid for 7, 30, 90 or 365 days;
- shown **once**, so copy it right away;
- revocable at any time.

Send it in the `Authorization` header only:

```bash
claude mcp add --transport http stella https://backend.stella.example.org/mcp \
  --header "Authorization: Bearer stella_pat_…"
```

A token sent in the address (`?token=`) is refused.

### After an update: refresh the tool list

Apps such as claude.ai keep a saved list of STELLA's tools, so a tool added in a newer STELLA version doesn't show up in a chat that started with the old list. You don't need to reconnect. In Claude, open **Settings → Connectors** and refresh STELLA's tool list, then start a new chat. Calling any STELLA tool in a chat, such as `whoami`, also refreshes the saved list for the next new chat. `whoami` reports `serverVersion` and `toolCount`, and the assistant is told to suggest reconnecting when its own list has a different number of tools; refreshing the list is enough.

## Scopes: read, write and delete

Every connection has one of three access levels, chosen when you sign in or create the token:

| Access | Scopes | What the assistant sees |
|---|---|---|
| Read | `mcp:read` | Only the read tools: lists, gets, transcripts, plan state, agent status and logs |
| Read/write | `mcp:read` + `mcp:write` | Also the tools that create, update, start, stop and close things |
| Read/write/delete | `mcp:read` + `mcp:write` + `mcp:delete` | Also the `…_delete` tools, which remove something for good |

A connection only gets the tools its scopes allow. A connection calling a tool outside its scopes by name gets "tool not found" — it was never registered for that connection. The refused call is still in the [audit log](#audit-log).

Read/write covers starting and ending sessions, agents and invitation links, not only editing personas and plans. It doesn't cover deleting: the `…_delete` tools need `mcp:delete` (#1048), so an assistant can only delete when you chose that.

Tokens and connected apps from before `mcp:delete` existed keep read/write. To let one delete, create a new token, or disconnect the app and connect it again, choosing read/write/delete.

Which tools need which scope:

| Scope | Tools |
|---|---|
| `mcp:read` (44) | `whoami`, `personas_list`, `personas_get`, `plan_templates_list`, `plan_templates_get`, `agent_types_list`, `agent_types_get`, `tts_voices_list`, `agent_configurations_list`, `agent_configurations_get`, `projects_list`, `projects_get`, `projects_stats`, `project_metrics_get`, `projects_public_link_get`, `project_collaborators_list`, `sessions_list`, `sessions_get`, `session_transcript_get`, `session_transcript_types_get`, `session_state_get`, `session_timeline_get`, `session_participants_list`, `session_analytics_get`, `session_invitations_list`, `env_var_templates_list`, `env_var_templates_get`, `agents_get`, `agent_logs_get`, `agent_metrics_get`, `agent_uploads_list`, `agent_uploads_build_status`, `agent_uploads_build_history`, `agent_uploads_shares_get`, `connectors_list`, `connectors_get`, `secret_requests_get`, `user_messages_list`, `user_messages_unread_count_get`, `agent_metrics_plan_completion_list`, `agent_metrics_stage_points_get`, `agent_metrics_timeline_get`, `session_monitoring_logs_get`, `connector_calls_list` |
| `mcp:write` (40) | `personas_create`, `personas_update`, `personas_duplicate`, `plan_templates_create`, `plan_templates_update`, `plan_templates_duplicate`, `plan_templates_generate`, `agent_configurations_create`, `agent_configurations_update`, `agent_configurations_duplicate`, `env_var_templates_create`, `env_var_templates_update`, `env_var_templates_duplicate`, `projects_create`, `projects_update`, `projects_public_update`, `project_collaborators_invite`, `project_collaborators_remove`, `sessions_create`, `sessions_update`, `sessions_close`, `session_invitations_create`, `session_invitations_revoke`, `agents_deploy`, `agents_restart`, `agents_stop`, `agent_uploads_create`, `agent_uploads_build`, `agent_uploads_shares_update`, `connectors_create`, `connectors_update`, `connectors_test`, `connector_shares_set`, `secret_requests_create`, `user_messages_mark_read`, `session_participants_remove`, `project_invitations_cancel`, `project_invitations_accept`, `project_invitations_decline`, `connector_tools_call` |
| `mcp:delete` (10) | `session_invitations_delete`, `connectors_delete`, `user_messages_delete`, `agent_configurations_delete`, `agent_uploads_delete`, `env_var_templates_delete`, `personas_delete`, `plan_templates_delete`, `projects_delete`, `sessions_delete` |

System admins also get, with `mcp:read`: `platform_settings_get`, `agent_reviews_list`, `agent_reviews_get`, `admin_dashboard_get`, `admin_users_list`, `admin_capacity_get`, `admin_monitoring_status_get`, `admin_sessions_list`, `admin_session_activity_get`, `admin_server_metrics_get`, `admin_usage_history_get`; and with `mcp:write`: `platform_settings_update`, `agent_reviews_approve`, `agent_reviews_reject`, `admin_users_verify`, `admin_users_set_admin` and `admin_capacity_record`; and with `mcp:delete`: `agents_delete`. Nobody else sees them, and calling one by name answers "tool not found" — it was never registered for that connection.

## The tools

There are 109 tools, plus 18 for system admins. The [tool reference](./tools.md) lists each one with its inputs and what it returns. They all follow one shape, which the server also explains to the assistant when it connects:

- Ids are named after what they point to (`projectId`, `sessionId`, `agentId`, `invitationId`, `personaId`, `planId`, `agentConfigurationId`, `agentTypeId`, `envVarTemplateId`). The name is the same in every tool.
- `…_list` returns `{ items }` with a summary of each, and `…_get` returns one in full.
- `…_update` takes the id and only the fields to change.
- Every write returns the resulting object as the matching `…_get` shows it.
- A failed call returns `{ "error": { "status": …, "message": "…" } }`. `404` also means the user has no access to it.

A typical run looks like this:

1. `sessions_create`.
2. `agents_deploy` with a plan, persona and configuration.
3. `session_invitations_create`, then send its `joinUrl` to the participant.
4. Poll `agents_get` until the agent is `RUNNING`.
5. Afterwards, `session_transcript_get` to read the conversation.
6. `agents_stop` and `sessions_close`.

## Limits

- **Deletes follow the app's rules** (#236), and every `…_delete` tool needs the `mcp:delete` scope on top (#1048). `personas_delete`, `plan_templates_delete`, `agent_configurations_delete` and `env_var_templates_delete` delete only the user's own rows, with no admin override. `agent_uploads_delete` deletes the user's own upload, or anyone's for a system admin, as in the app. `sessions_delete` works for any member of the session's project, the same as in the app; a system admin has no more reach. `projects_delete` is for the project's owner or a system admin, the same as in the app (#267). `connectors_delete` deletes the user's own connector (#233). `agents_delete` stays for system admins only: deleting an agent for good is outside what the app lets a user do.
- **Secrets never go through the chat.** No tool takes a secret for a template, a connector or a deploy: an API key in a template, a connector's token, or an env var override at deploy. A call that sends one is refused and saves nothing. (`projects_public_update`'s own `envVars` still take values in the call; see below.) Instead a tool hands back a **secret request link**, which the assistant gives to the user (see [Secrets](#secrets) below). Template settings the agent type declares with a non-secret type (`string`, `boolean`, `integer`, `number`, `enum`) can still be sent in the call.
- An assistant only reaches projects its user is a member of, and only personas, plans, configurations and env var templates its user owns. System-default personas can be read but not changed.
- **Project collaborators:** only the project owner can invite or remove one; any member can read the list. `projects_delete` is for the owner (or a system admin) only, as in the app.
- **Public project setup:** `projects_public_update` doesn't take raw plan content or pipeline config, the same as `agents_deploy`: it names a plan template, persona, agent configuration and env var template instead. Its own `envVars` are write-only and never returned. Only the project owner can bind or move connectors on the public agent.
- **Closed sessions:** agents are refused in a session that is closing or closed. `agents_deploy` and `agents_restart` fail there, and a closed session can't be reopened over MCP.
- A session has at most one open invitation link. Revoke it before making a new one.
- **Reading secrets:** `env_var_templates_list` returns variable names, never their values. `agents_deploy` doesn't take raw configuration or secret env var values: it names a plan, persona, configuration and env var template instead, its `envVars` take only the optional, non-secret settings the agent type declares, and secret overrides come through a filled `secretRequestId`. Agent output leaves out the deployment snapshot and Kubernetes names.
- `agents_stop` stops the agent and removes its pod; it doesn't delete the agent.
- **Uploaded agents:** `agent_uploads_create` packs its files into a package itself, so it only takes text files — it can't carry a binary asset the web upload's `.zip` could. `agent_uploads_delete` is system admins only, and can delete anyone's upload (the underlying service has always let an admin bypass the ownership check here).
- **Inbox:** `user_messages_list`, `user_messages_mark_read` and `user_messages_delete` only ever see or touch the caller's own messages.

## Secrets

Secrets reach STELLA from an assistant only through a **secret request link**. The assistant never sees them, and neither does the chat transcript.

1. A tool that needs a secret answers with `secretRequest`. `env_var_templates_create` does this when the template lacks env vars the agent type requires, and `connectors_create` does it for a bearer connector. A refused `env_var_templates_update` or `connectors_update` carries the link in its error. `secret_requests_create` asks for one directly, including env var overrides for a single `agents_deploy`.
2. The assistant gives the user `url`. It opens a STELLA page, after login and for the link's owner only, where the user types the values or drops a `.env` file. Or the user runs `uploadCommand` (`curl … --data-binary @.env …`) next to the file. For a connector, a file holding only the token, or a `token=` line, needs nothing more; a file with several keys needs `?key=NAME` added, the key that holds the token.
3. `secret_requests_get` shows when the link has been filled, and which keys were set.

A link:

- **works once**, filled either way, and lasts **10 minutes**. After that it answers `410 Gone`. A newer link for the same template or connector replaces the open one.
- **is the only credential for the curl upload.** Anyone who has the link can fill it within those 10 minutes, so it is not something to post. They can only write values, never read any, and the owner gets an inbox message for every fill, naming the keys that were set.
- **shows key names only.** No tool returns a value, and neither does the curl upload's answer.
- **is audited:** when it was created, opened and filled, from the browser or by upload, from which IP address and user agent, and which keys. Values are never logged.

A deploy override is filled in the same way and passed to `agents_deploy` as `secretRequestId`. It may ask only for env vars the agent type declares. One deploy uses it up. A deploy that is refused gives it back for the next try. A deploy with an override that is not filled in yet is refused, the same way a deploy missing a required env var is. A filled override waits **an hour** for its deploy; after that it reads as `expired` and its values are deleted. `agents_deploy` can take `envVars` and an override together, as long as no key is in both: a call that sets one key in both places is refused, before the override is used.

A template link takes every key in a `.env` file: keys the link didn't ask for become custom variables of the template, and reach the agent's pod. The page lists them before anything is saved, so a project's own `.env` with unrelated secrets is better replaced by a file holding only the keys asked for. A deploy override link takes only the keys it asked for and ignores the rest. A connector link takes one value.

## Audit log

**Every** MCP call is recorded in the `McpAuditLog` table: reads and writes, successful or failed. That includes a call to a tool the connection can't see, refused as "tool not found": its record has the error code `insufficient_scope`, or `not_system_admin` for a system-admin tool. One request records at most 20 such calls; the server log counts the rest. A record holds:

- the user;
- the personal access token or signed-in app that made the call;
- the tool and a summary of its arguments, with secrets removed;
- whether it succeeded, and the error code if not;
- how long it took.

Records are deleted after 90 days.

## Known limitations

- After `agents_stop`, `agents_get` still shows the agent's last health as `ready` ([#807](https://github.com/c4dhi/STELLA/issues/807)).
- A session's `messageCount` counts every stored message, including analytics, not just what was said ([#808](https://github.com/c4dhi/STELLA/issues/808)).
