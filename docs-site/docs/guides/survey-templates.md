---
sidebar_position: 7
title: "Survey templates"
---

# Survey templates

A survey template holds the pages a participant goes through around a STELLA session: consent, questions before the conversation, the conversation itself, and questions after it. You build templates under **Settings › Survey Templates**, share them with colleagues, and give a project its own copy.

This page covers building and sharing surveys, running them for participants, and reading the results.

## Pages

A survey is a list of pages, in the order participants see them. There are three kinds:

- **Components page:** questions and other blocks, dragged in from the palette.
- **Full-text page:** one page of text, written in Markdown, for instructions or information.
- **Session page:** the STELLA conversation. A survey has at most one. It has an introduction shown before the participant starts, and for each way a session can end (completed, time limit, connection lost, agent error, left) it says where the participant goes next: the next page, a later page such as "Why did you stop?", or the end of the survey. You can also let the same link resume an unfinished session.

Drag pages in the page list to reorder them.

![The survey builder: the page list on the left, the selected page in the middle, and the component palette with the page's settings on the right, here a screening rule](../../assets/img/survey-builder.png)

## Components

| Component | What it is |
|---|---|
| Text | A block of Markdown text |
| Image | An uploaded PNG, JPEG, GIF or WebP image (at most 5 MB), with alt text and a caption |
| Consent | The consent text, a checkbox label, and optionally the text as a PDF. Changing the text raises the consent version, which is stored with each consent |
| Single choice | One option from a list |
| Multiple choice | Any number of options, optionally with a minimum and maximum |
| Matrix / Likert | Rows rated on a scale of 2 to 11 points, with a label per point |
| Free text | A short or long text answer |
| Number | A number, optionally whole numbers only, within a minimum and maximum, with a unit |
| Slider | A value between a minimum and maximum, with labels at both ends |

Each question has an **Answer** setting: *Optional*, *Reminder* (asks once, then lets the participant go on) or *Required*.

Use uploaded images in surveys. Text can also show an image from another website, but then each participant's browser loads it from that site, which sees their IP address.

## Conditions

A page or a question can be shown only when earlier answers match, for example "show *Which ones?* only if *Used a voice assistant?* is *Yes*". A condition can check answers given **before** it: on an earlier page, or earlier on the same page. That way a participant's path never depends on something they haven't seen yet. Combine several rules with *all* or *any*.

Pages after the session page can also depend on **how the session ended**: completed, time limit, connection lost, agent error or left. For example, show *Why did you stop?* only when it didn't end as completed.

### Screening

A questions page before the session page can **end the survey after this page**, for example "when *How old are you?* is less than 18". In the page's settings, set *End the survey after this page* to *When…* and add the rules. They can use questions on that page and before it. A participant who matches finishes there, without the conversation, as *screened out*. Everyone else goes on as usual.

## Neutral by default

The survey tool shouldn't steer participants. Everything it adds by itself starts neutral, and you change a default only on purpose:

- New questions are **optional**, and nothing is pre-selected.
- A **slider has no handle and no value** until the participant touches it. A slider that was never moved is stored as "not moved", never as a number. A slider can't be given a start value.
- Options and matrix rows keep **the order you entered**, because validated scales need it. You can shuffle them per question; each participant then keeps their own order on reload, and that order is stored for analysis.
- Questions that aren't required (optional and reminder) show a **"No answer"** choice, on every matrix row too.
- The **progress bar is off**.
- **Back** works within the pages before the session and within the pages after it, never across the session, so the conversation can't change earlier answers.
- The **agent doesn't see survey answers** unless you turn that on.
- The texts the tool shows by itself (Continue, Back, No answer, the reminder and required messages) are short and neutral, and you can edit them under **Survey settings**.

## Sharing a template

The owner can share a template with other STELLA users, by their email address:

- **Can edit:** change pages and components, duplicate the template and use it in their own projects.
- **Can use:** use it in their own projects and duplicate it. They can open it but not change it.

Only the owner shares, unshares or deletes a template, and only the owner sees who it is shared with. Someone it was shared with can remove themself. Sharing covers the template only: it never shows anyone participant answers.

Under **Survey Templates**, the tabs **Mine**, **Shared with me** and **All** show the templates each way.

### When two people edit at once

There's no live co-editing. Every save names the version it started from. If someone else saved in the meantime, your save is refused and the editor says who saved a newer version. You can:

- **Load version N:** load their version and drop your unsaved changes.
- **Copy my changes first:** load their version and keep your unsaved one open beside it, so you can make your changes again.

## A project's copy

A project uses its own **copy** of a template. Later edits to the template never reach it, so a study that is running doesn't change under you. In the project:

- The copy says which template and version it came from, and how many things the project changed. **Show changes** lists them, and **Reset to template** undoes a change to one component.
- When the template has a newer version, **update copy** moves the copy onto it and keeps the project's own changes. If the new version removed a page or component the project had changed, those changes can't be kept, and STELLA lists them.
- **Save as new template** turns the copy into a template of your own.

Every save of a project's copy is kept as a version, so answers can always be traced to the exact survey a participant saw.

## Participants: one link

A participant gets one link and goes through everything from it: the pages before the conversation, the conversation, and the pages after it.

![A participant's pre-survey page, as it looks in the browser](../../assets/img/survey-participant-page.png)

- **Public link:** pick a template in the public link settings. Everyone who opens the link gets the project's copy. The agent starts only when a participant reaches the session page, so people who stop earlier don't cost a conversation. The welcome message isn't used while a survey is set; the session page's intro takes its place.
- **Invitation:** pick a template when you invite someone. The invitation gets a fixed copy of the template as it is at that moment: later edits to the template don't reach it, and the copy itself can't be edited. To change the survey for someone you invited, change the template and invite them again.

Opening the link again continues where the participant stopped. They can't skip ahead to the conversation, and they can't go back into it once it has ended: how it ended (completed, time limit, connection lost, agent error, left) picks the next page, as set on the session page, and **Back** never goes past the conversation. Declining the consent ends the survey there.

During the conversation the participant has an **End** button. After they confirm, the conversation ends as *left* and the survey goes on.

If the conversation is interrupted (the connection drops, the tab is closed, the page reloads), the session page's setting **A participant who reconnects resumes the session** decides what happens:

- **On** (the default): reopening the link within 2 minutes takes them back into the same conversation. The survey page also offers **Continue without it**, which counts as *left*. After 2 minutes away, or once the session has closed, the conversation counts as *connection lost*, and reopening the link continues the survey from the page set for that ending (see [What's recorded](#whats-recorded-for-each-participant)).
- **Off:** the conversation counts as *connection lost*, and the survey goes on to the page set for that ending.

With a survey, the screens STELLA shows before a conversation without one are skipped: the survey's own pages do the consent and the welcome. The microphone check stays.

STELLA checks every answer when the participant presses **Continue**, never before. Shuffled options and rows are shuffled once per participant, and the order each participant saw is kept with their answers, as is the kind of device they used (phone, tablet or desktop).

Once someone has started a survey, the project's copy can't be replaced or removed, so their answers keep the survey they belong to. You can still edit it; every save is a new version, and each participant stays on the version they started.

## What's recorded for each participant

Each participant's record holds their answers, their session, and the following.

- **Journey.** Every step, with its time: opened the link, consented (with the version of the consent text they saw), each page, Back, session started, session ended, finished. Time spent on a page is the gap to the next step.
- **How the conversation ended.** One of *completed*, *time limit*, *connection lost*, *agent error* or *participant left*. Two sources are kept:
  - what the participant's browser reported when they came back;
  - what the server knew: the plan reached its end, the time limit fired, the agent failed, a researcher closed the session, or everyone left.

  The server wins where it is certain: completed, time limit and agent error. Otherwise the participant's report stands. A participant who leaves the conversation without coming back to the survey is recorded as *connection lost* once they have been gone for 2 minutes, or when the session closes, whichever is first. Opening their link later continues the survey from the page that ending leads to.
- **Outcome**, when they finish:
  - *completed*: the conversation completed or reached its time limit;
  - *screened out*: a screening page ended the survey before the conversation (see [Screening](#screening));
  - *failed*: connection lost or agent error;
  - *dropped out*: they ended the conversation themselves;
  - *declined consent*.

  A participant who stops partway has no outcome; their last step shows where.
- **Reason for stopping.** Mark one question as *This asks why they stopped*. It must be a single choice, multiple choice or free text question on a page after the session. Its answer is kept as the participant's reason. **Add page → "Why did you stop?"** adds a ready-made page: one optional question with neutral reasons, shown only when the conversation didn't complete or reach its time limit.
- **Only the answers on the path taken.** If a participant goes Back and changes an answer, so that a page they already answered no longer applies, that page's answers are dropped when they finish.

## Panels such as Prolific

In **Survey settings**, under *Panels such as Prolific*:

- **URL parameters to keep.** Name the parameters the panel adds to your link. STELLA stores them on the participant, next to their answers. Parameters not on the list are ignored. **Add Prolific parameters** adds `PROLIFIC_PID`, `STUDY_ID` and `SESSION_ID`. The panel then shows what to append to the survey link you give the panel. For Prolific that is `?PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}`.
- **Where participants go.** Set one web address per outcome. The end page shows *Thank you* and moves on after a moment. A *Continue* link stays in case the redirect is blocked. Leave an outcome empty to keep the thank-you page.
  - *Completed*: finished the survey.
  - *Screened out*: a [screening](#screening) page ended the survey early, or they did not consent.
  - *Failed*: connection lost, agent error, or they left the conversation.

  A redirect can contain a kept parameter as `{PROLIFIC_PID}` and the participant code as `{code}`. Both are filled in for each participant.
- **Also show the participant code.** For panels that ask participants to paste a code. The code has 8 characters. It starts with `s-` when screened out and `f-` when failed, as STELLA's session codes do. With a code shown, the page waits for the participant to copy it and click *Continue*.

On a public link, a browser that opens the link again with the same parameters continues where it was. A link with other parameters starts a new participant, for example a second panel participant on a shared computer.

The template carries these settings as defaults, and a project's copy can change them.

## Survey results

On the project page, **Survey › Results** opens what participants did. Pick the survey at the top (the public link's copy, or an invitation's) and, if you like, a period: a participant counts in it by when they started.

- **Cards:** how many opened the link and finished the survey, how many sessions completed of those started, and the median session length.
- **Where participants dropped out:** opened the link, consented, finished the pre-survey (reached the session page), session started, session completed, finished the survey. Each bar shows how many were lost since the one before. *Finished survey* also counts people whose session ended early and who still answered the pages after it; the note under the chart says how many. Click a bar to list the participants who got that far and no further.
- **How sessions ended:** the endings above, and the answers to the reason question from those whose session ended early (connection lost, agent error or left).
- **Answers per question:** option counts, a matrix's rows with their distribution and mean (on a 1 to n scale), a number's or slider's spread with mean, SD and median, and the free texts. The questions are the survey's current version; answers from earlier versions count where the question still exists. *No answer* and untouched sliders are counted apart, not as answers.
- **Participants:** any URL parameters kept from a panel's link (such as `PROLIFIC_PID`), outcome, how the session ended and after how long, the reason given, and the last step. Filter by outcome or last step, and **Open** one.

![The results page: the cards, where participants dropped out, and how sessions ended](../../assets/img/survey-results.png)

![The participants list at the bottom of the results page, with outcome, how the session ended, the reason given and the last step](../../assets/img/survey-results-participants.png)

One participant's page shows their journey with times, their answers by page as they saw them (pages they weren't shown say so), and their conversation beside it, with its length, turns, average response time, plan progress and agent errors. **Previous** and **Next** walk the list.

![One participant's page: their journey, their answers by page, and the conversation beside them](../../assets/img/survey-participant-detail.png)

## Export

**Export CSV**, at the top right of the results page (see the first screenshot under [Survey results](#survey-results)), downloads one CSV with one row per participant: a pseudonymous id, where the run is and how it ended, the reason for stopping, session metrics and a link to the transcript, the panel id(s) kept from the link (see [Panels such as Prolific](#panels-such-as-prolific)) and the participant code if the survey shows one, then every question. `GET /projects/:projectId/survey/export` is the same CSV, and `GET /projects/:projectId/survey/export/codebook` is a second CSV that lists every column the export can produce, with what it means. The export always covers the whole project, every survey and every period; it ignores the results page's survey and date filters.

- A cell holds the **label** a participant would recognize (an option's text, a matrix point's label), not its internal id; the codebook's `values` column gives the `id=label` mapping behind each one. An unlabelled matrix point (usually a middle one) is numbered from 1, the same as the results view. Each participant is labelled with the wording of the survey version they actually answered, even if a later edit renamed an option.
- A multiple-choice answer is the chosen labels joined with `; `.
- A participant who never reached a question, left it unanswered, or never touched a slider has a blank cell there.
- If a study's survey changed between participants, the export's columns are the union across every version used; a participant who didn't see a given question has a blank cell there too.
- The file holds personal data when a panel id or participant code is kept: anyone a project member shares it with can see those.
- A text cell that starts with `=`, `+`, `-` or `@` gets a leading `'`, so a spreadsheet never reads it as a formula; a plain CSV reader just sees it as the cell's first character. A plain number such as `-5` is never prefixed.

## Consent, storage and deletion

**Consent comes first.** A survey asks for consent before it stores any answer or starts the conversation: a consent component on a page every participant sees, with no condition of its own, on or before the first page with a question or the session page. A survey that breaks this can be built and edited, but participants can't start it, and the project's Survey panel says why. If a participant declines a consent, the survey ends and only their consent answers are kept. That includes a later consent, such as one for recording on a second page, and a decline after going Back: every other answer they gave is removed.

**What is stored, and where.** Everything is in STELLA's database on the server that runs your project.

- Before consent: that the link was opened, when, and on what kind of device; the URL parameters the survey's settings keep (such as `PROLIFIC_PID`), because the panel needs them to pay or redirect; the participant code.
- After consent: the answers, the order shuffled options were shown in, the journey step by step, how the conversation ended and the reason for stopping.
- The conversation itself (transcript and session) is stored with the session, as without a survey.
- Images on survey pages are files in STELLA's storage, readable by anyone with their link.

**Deleting.**

- **One participant:** **Delete** on their page in the results. It removes their answers and journey, and their session with its transcript and invitation. If other participants share that session, the session is kept and only this participant's record goes.
- **A session or an invitation**, deleted anywhere in STELLA, takes the participant's survey record and answers with it.
- **The project's survey** or the whole project: every participant's record goes with it.

**Retention.** In **Survey settings**, *Delete each participant's record after* a number of days (1 to 3650). Each night STELLA deletes records that finished, or were last touched without finishing, longer ago than that: answers and journey. Sessions and their transcripts are not deleted by retention; delete them in the project. Empty keeps records until you delete them. A template's setting is the default for its copies.

**Unused images.** An uploaded image that no template, project copy or saved version places any more is deleted, with its file, 7 days after it was uploaded.

**Exports** identify participants only by a pseudonymous id, the participant code and the URL parameters kept, never by the name on an invitation or anyone's email.

## Importing from LimeSurvey

Under **Settings › Survey Templates**, **Import LimeSurvey file** turns a LimeSurvey survey export (`.lss`, from LimeSurvey 3 to 6: *Display/Export › Survey structure (.lss)*) into a new template of yours. A list then shows what was left out or changed; it isn't kept, so read it before you close it. Nothing is shared and no project changes until you use the template.

- The welcome text becomes a first full-text page and the end message a last one. Each question group becomes a page, with its description as a text at the top.
- Question texts, help, mandatory (*required*; LimeSurvey's *soft mandatory* becomes *reminder*), random order, minimum and maximum answers, number limits and maximum characters carry over. LimeSurvey's HTML becomes plain text.

| LimeSurvey | STELLA |
|---|---|
| List (radio), List (dropdown), List with comment, Yes/No, Gender, 5 point choice | Single choice. A dropdown becomes radio buttons; the comment box is dropped. |
| Multiple choice, Multiple choice with comments | Multiple choice. The comment boxes are dropped. |
| "Other" on a list or multiple choice | A plain *Other* option, without its text box |
| Short, Long and Huge free text | Free text (one line, or several) |
| Numerical input | Number |
| Multiple numerical input | One number per field, or one slider per field when it uses the slider layout |
| Multiple short text | One free text per field |
| Array, Array (5 point), Array (10 point), Array (Yes/No/Uncertain), Array (Increase/Same/Decrease) | Matrix, 2 to 11 points. An Array's answer codes become points 1 to n. |
| Text display | Text |
| Date/Time, Ranking, File upload, Equation, Array dual scale, Array by column, Array (numbers), Array (texts), Language switch | Not imported; listed |

Not imported, and listed where they were set: conditions (relevance) on questions and groups, so every page and question is always shown; validation patterns; every language but the survey's base language. LimeSurvey has no consent component, so add one on or before the first page with questions. Add a session page where the conversation belongs.

The file is read as a LimeSurvey export only. A file with a DOCTYPE or entity declarations is refused, and files are at most 10 MB.

## Over MCP

Every operation on this page is also an MCP tool: `survey_templates_*`, `survey_template_shares_*`, `project_survey_*`, `survey_images_upload`, `survey_results_get` and `survey_participant_get` for the results, `project_survey_export_get` and `project_survey_export_codebook_get` for the export, `survey_participant_delete` to delete one participant, and `survey_templates_import_lss` for a LimeSurvey file. `session_invitations_create` takes a `surveyTemplateId`. See the [tool reference](../mcp/tools.md#study-surveys).
