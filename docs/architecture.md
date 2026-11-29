# Architecture

Tutor is a language-learning app where **the learner drives and AI tools
teach**. Stack: Vite + React 19 + Tailwind 4 frontend (`src/`), Convex backend
(`convex/`), Convex Auth (password and Google providers), Convex AI Gateway for LLM,
speech-to-text and text-to-speech (gateway needs a paid Convex plan; voice is
alpha — see https://docs.convex.dev/ai-gateway/voice.md).

See [roadmap.md](roadmap.md) for what's built and what's next, and
[voice.md](voice.md) for speech models and gateway quirks.

## Core model: items + evidence

Everything is **profile-scoped**. A user owns several profiles; each is one
language pair (`baseLang` → `targetLang`) plus an optional goal, with fully
separate progress.

| Table | Role |
|---|---|
| `profiles` | Language pair + goal. `baseLang` is also the language AI explanations/feedback should use. |
| `userSettings` | Per user: `activeProfileId`, `uiLocale`. |
| `units` / `lessons` | Curriculum per profile: ordered units containing ordered lessons (see "Ordering" below). A unit has the learner's own `definitionOfDone` and is only closed by them. A lesson's `profileId` is always its unit owner's, also for lessons an editor added to a shared unit. |
| `unitShares` | A unit shared by its owner with another user as `viewer` or `editor`; `profileId` = the recipient's profile it appears in (same language pair), absent while they have none or haven't picked one. `order` = where the member placed it among their profile's units. `syncRequestedAt` = a sync of their copies is queued. See "Sharing units" below. |
| `lessonItems` | Many-to-many lesson ↔ item, **per profile**: a shared lesson has the owner's links plus each member's links to their own copies (always read with `lessonItemIds(ctx, lessonId, profileId)`). Progress lives on items, so an item practised anywhere counts in every lesson containing it. Lesson progress = mean item strength + due count; unit = over the distinct items of its lessons (`units.tree`). The virtual **Everything** lesson covers all items; a **unit page** practises the distinct items of all its lessons. Practice functions take an optional `lessonId` or `unitId` (the "scope"; neither = Everything), resolved by `scopeItemIds` in `convex/lib/scope.ts`, which also checks the profile has access to the lesson/unit (owner or member). |
| `cards` | Ready-made practice material for cheap modes: `meaning` (base-language gloss → target word) or `form` (prompt with `___` gap + `cue`, e.g. conjugation). Answering credits every item in `itemIds`. Created once (seed or AI lesson builder), then free to practise. `sourceCardId`: a member's synced copy of a shared unit's card. |
| `cardStats` | How a profile does on one card (= one form of a word, e.g. être · présent · ils): `correct`, `incorrect`, `streak`, `lastCorrectAt`. Written by every card answer (flashcards, say the word, drill) via `recordCardAnswer` in `convex/lib/cardStats.ts`; deleted with the card (`deleteCard` in `convex/cards.ts`, and the sharing sync's cleanup). `formHealth` (`convex/lib/formHealth.ts`) turns it into `new` / `weak` / `learning` / `known` (streak ≥ 3). Item progress stays per item; this is the per-form layer under it. |
| `readings` | Reading comprehension text per lesson or unit (`lessonId` / `unitId`; neither = Everything): title, text, `glossary` (every word form → gloss, optional `itemKey`), questions (true/false or choice, `itemKeys`), cached read-aloud audio, `lastScore` + `lastAnswers`, optional `illustrations` (scene prompt per paragraph + image). All texts are kept as history (`reading.history`, `reading.get`). In a shared lesson/unit every member sees every member's texts. |
| `readingResults` | A member's own score and answers for a text another member of a shared unit generated (the author's stay on the reading). |
| `coachThreads` | One row per coach conversation (`@convex-dev/agent` thread): `title`, optional `focus` (the item or lesson notes it's about). |
| `proposals` | Lessons (full items + cards) or unit outlines the coach proposed in chat; `pending → accepted/dismissed`. Content is created only on accept. |
| `ttsCache` | Shared TTS clips keyed by `lang|model|voice|text` (whitespace collapsed), reused across all learners. Written only through `convex/tts.ts` (`cachedSpeech`): card pronunciations and translation model answers. Files are never deleted. |
| `items` | A unit of knowledge: `kind` = `lemma` (base word form; inflected forms are evidence on it), `chunk` (set phrase), `grammar` (point from a fixed per-language list — map onto existing keys, don't invent duplicates), `glyph` (letters/kana). Holds spaced-repetition state. Unique per profile on `(kind, key)`; keys are normalized (NFC, lowercase, trimmed). Optional `details` (study material, see below). `sourceItemId`: created as a member's copy of a shared unit's item; its content follows the source until the member edits it. |
| `evidence` | Append-only log: item × outcome (`correct`, `incorrect`, `lookup`, `exposure`) × `source` (lesson type). **Every lesson type reports through `recordEvidence` in `convex/items.ts`.** |
| `users` | Convex Auth's table plus `approvedAt`. Sign-up only puts a user on the **wishlist**; until an admin approves them (`convex/wishlist.ts`, "Wishlist" in the admin nav) they only see a waiting page. Admins always have access. New sign-ups email the owner (`convex/notifications.ts`, scheduled from `newUser` in `convex/lib/accounts.ts`). Sign-in: password or Google. `convex/lib/accounts.ts` replaces Convex Auth's `createOrUpdateUser` (so `afterUserCreatedOrUpdated` is **not** called; put new-user side effects in `newUser`). A Google sign-in with a Google-verified email joins the one existing user with that email; if that user's email was never verified (every password account), its password login and sessions are deleted. A password sign-up for a taken email is refused. Emails are stored and compared lowercase (`normalizeEmail`), including the password login key (older accounts were migrated in November 2026). Tests: `convex/accounts.test.ts`. |
| `roles` | Admin role per user. Granted only from the CLI to an existing account: `npx convex run admin:grant '{"email":"…"}'` (`admin:revoke` to undo). |
| `recordings` | Learner audio in file storage, owned by a user; upload via `convex/recordings.ts`, actions check ownership with `recordings.getOwned`. |
| `exercises` | Translation challenge queue: one generated sentence (`prompt` in base language, accepted `answers`, `itemIds`, pre-rendered TTS of the model answer, from the shared `ttsCache`). Status `generating → ready → answered` (or `skipped`/`failed`). One pending exercise per profile and scope (`lessonId` / `unitId`, neither = Everything). |
| `attempts` | An answer to an exercise (`speech` transcript or `text`), with verdict, minimal correction, feedback, per-item outcome (`correct`/`incorrect`/`inaudible`), mistakes, `contested`. |
| `mistakes` | Recurring error patterns (`pattern` tag like `aux:avoir-for-etre`), counted, optionally linked to an item. Write via `recordMistake`. |

Lesson types are meant to be plugins: generator (AI action) + UI + grader that
writes evidence/mistakes. Progress views are derived from items + evidence.

### Practice modes (per lesson, cheapest first)

| Mode | Cost | Where |
|---|---|---|
| Flashcards (multiple choice / typed) | free | `practice.drawCards` + `practice.answerCard`, `src/lessons/Flashcards.tsx` |
| Drill | free | `drill.deck` + `drill.answer`, `src/lessons/Drill.tsx`, round rules in `src/lessons/drillRound.ts` |
| Say the word | 1 STT call (~$0.0001) | `practice.checkSpoken` (local match via `convex/lib/text.ts`), learner can overrule, `src/lessons/SayWord.tsx` |
| Sentences | LLM generate + grade | translation challenge below, scoped by `lessonId` |
| Reading | 1 LLM call per text (reused), TTS on request | `convex/reading.ts`, `convex/ai/readingAi.ts`, `src/lessons/Reading.tsx` |
| Passive flashcards | free (TTS once per card if "Read aloud") | `practice.allCards`, `src/lessons/PassiveCards.tsx` |
| Passive learning | free (shows existing item details) | `items.list`, `src/lessons/PassiveStudy.tsx` |

The passive modes are slideshows to leave running and glance at, built on
`src/lessons/Slideshow.tsx` (shuffled loop until paused, speed
slow/normal/fast, previous/next, a bar showing time left, screen wake lock).
They record **no evidence**: the learner isn't actively engaged, so they never
change progress. Passive flashcards show each card's prompt and then its answer.
With "Read aloud" on, the answer stays up until its audio finishes. Passive
learning shows each item with its study details (see below) for a base time
plus time per word of content.

Generated content is kept for revisiting: earlier reading texts (with saved
answers, retakeable) and answered sentences (`translation.history`: prompt,
model answer + audio, learner's answer and correction).

Illustrations (opt-in checkbox): the text writer adds up to 3 English scene
prompts tied to paragraphs; `reading.draw` renders each with `IMAGE_MODEL`
(alpha image API, ~30 s and a few cents per image) in the background, so the
text is readable immediately and pictures fill in.

Audio playback goes through `src/lib/ListenControls.tsx`: "Listen" and
"Slower" (same audio at 0.7× with pitch preserved, no extra TTS).
`src/lib/audioPlayer.ts` sets `navigator.audioSession.type = "playback"` before
each clip so iOS plays it with the mute switch on (every clip starts from a
tap); `useRecorder` switches to `"play-and-record"` while the mic is open.

Reading: tapping a word shows its gloss instantly (glossary generated with the
text; `src/lessons/glossaryTokens.ts` does longest-match tokenizing, without
word boundaries for Japanese). On submit, looked-up items get `lookup`
evidence, items of correctly answered questions get `correct`, wrong answers
only `exposure` (a comprehension slip doesn't pin down a word). Check prompts
with `npx convex run reading:smokeTest '{"baseLang":"es","targetLang":"fr"}'`.

Drill (URL segment `/drill`): the learner picks a set (card kind; on a unit
page its lessons as chips; for form cards the grammar items, i.e. tenses,
they credit) and gets **every** card of it, typed. A miss comes back three
cards later; the round ends when every card has been answered right, then
offers the missed ones again. Forms whose `cardStats` say `known` are left out
unless the learner includes them, so a round is mostly what they don't know
yet. Every answer updates `cardStats`; only the **first** answer to a card in
a round is evidence on its items (re-asks after a miss would inflate
progress). After a miss it shows the word's forms table (from
`items.details`) with the missed form highlighted (`cellMatches` in
`convex/lib/text.ts`). The choice of set is remembered per scope in
`localStorage` (`tutor.drill.<scope id>`).

Typed answers (flashcards and drill) go through `checkCardAnswer`: accent-only
slips count as right but are pointed out, and for a gap card the words before
the gap may be typed too ("nous sommes" for "nous ___"). Accent buttons for the
learned language (`accents` in `convex/lib/languages.ts`) sit under the input
(`src/lessons/AccentBar.tsx`).

`drawCards` ranks cards by due items then weak items, max two per item, with
seeded shuffling (the client passes `seed`) and distractors from sibling
cards (other forms of the same verb) or the same lesson. Cards are drawn once
per round with a one-shot query so the deck doesn't reshuffle.

Spaced repetition: a `correct` answer only reschedules an item when it's due
(drilling flashcards doesn't push items months out); `incorrect` always counts.

Starter content: `convex/seeds/` (`StarterUnit` shape in `seeds/types.ts`),
inserted with `units.insertUnit` / `insertLesson`, which reuse existing items
and cards. Spanish→French: unit "Lo básico" (5 lessons, ~92 items, ~808 cards).

### Cards: viewing and editing (`convex/cards.ts`, `src/lessons/CardEditor.tsx`)

Cards aren't a black box: an expanded item in the item list shows its cards
("N cards"), each with a dot for how the learner does on it (`formHealth`) and
a pencil to edit (prompt, cue, answer, also-accepted answers, delete), plus
"Add a card". Its forms tables are coloured the same way (cell ↔ card answer
via `cellMatches`; a cell several cards share, like je/tu finis, takes the
weaker one). After answering in Flashcards or Drill, "Edit card" and "Ask the
coach" (focused on the card's word) are offered.

All card edits go through the helpers in `convex/cards.ts` (`changeCard`,
`deleteCard`, `addCardForItem`), used by the app (`cards.update` / `remove` /
`add`), the coach's card fixes and the MCP tools: edits to a shared unit's
card go to the owner's card via `cardEditTarget` and are synced; viewers
can't change shared cards (`viewOnly`). Errors reach the app as `ConvexError`
codes (`viewOnly`, `duplicate`, `invalid`, `notFound`), translated in
`cardEdit.errors`.

### Study material (`convex/study.ts`, `convex/ai/studyAi.ts`, `src/lessons/study.tsx`)

What the learner reads, as opposed to practises, all written by `COACH_MODEL` in
the base language:

- `items.details`: facts (gender, plural, auxiliary…), tables (e.g. one
  conjugation table per tense), explanation, examples. Shown when an item row
  in the item list is expanded.
- `lessons.guide`: read-through study notes, 2–5 sections of text with
  optional tables and examples. Shown as "Study notes" above the practice
  modes.

Study text (section bodies, item explanations) is Markdown, rendered by
`StudyText` (`src/lessons/StudyText.tsx`, react-markdown + remark-gfm +
remark-breaks). Single newlines are line breaks (lyrics, line-by-line
translations), so older plain-text notes render as before. Raw HTML and images
are not rendered; links open in a new tab. Section headings, tables and
examples stay structured fields of the guide, not Markdown.

Lessons created by the coach (`coach.accept`, `coach.finishBuild`) get both
automatically (`startLessonStudy`). Older lessons and the starter unit show an
"Ask the coach to fill in" button (`study.fillLesson`). Each item has its own
button (`study.fillItem`), which also covers items outside any lesson. Only
missing parts are written: 8 items per LLM call, in parallel, saved batch by
batch. Status lives in `lessons.guideStatus` / `items.detailsStatus`
(`writing` / `failed`). Prompt check:
`npx convex run study:smokeTest '{"baseLang":"es","targetLang":"fr","title":"…","items":[…]}'`.

### Coach chat (`convex/coach.ts`, `src/coach/`)

The coach is a side panel (`src/coach/CoachPanel.tsx`; full screen on phones)
opened from the header (or "Coach · new lessons" in the nav, which starts a new conversation), over the right side of whatever page is showing (it floats, so the page doesn't move). All coach buttons use `CoachButton` (`src/coach/AskCoach.tsx`). It holds one
conversation at a time, a list of earlier ones (`coach.threads`) and a "new
conversation" button; `coach.send` without `threadId` starts a conversation
titled after its first message or its topic.

Iterative chat built on the `@convex-dev/agent` component (mounted in
`convex/convex.config.ts`; needs convex ≥ 1.46). The learner describes a lesson
or asks for a plan; the coach (`COACH_MODEL`) replies in the base language and
calls one of its tools, which only write a `proposals` row:

- `proposeLesson` — complete lesson: items + cards (cleaned by
  `cleanContent`), into an existing unit or a new one.
- `proposeUnit` — outline of lessons with a `focus` each.
- `proposeItemFix` / `proposeNotesFix` — corrected gloss/notes/details of an
  item (found by kind + key) or a lesson's study notes (whole `guide`),
  proposed only when the learner asks for a change.
- `proposeCardFix` — changes to an item's cards (`update` by cardId, `remove`,
  `add`), stored with each card's line before/after (`was` / `now`) for the
  proposal card. A conversation focused on an item gets its cards (ids, text,
  accepted answers, how the learner does on each) in the instructions.

"Ask the coach" buttons (`src/coach/AskCoach.tsx`, provided through
`AskCoachContext` from `App`) sit on the study notes and on each expanded
item. They open the panel on a new conversation about that topic; its first
`coach.send` carries it as `focus`, stored on `coachThreads.focus`. `respond`
puts the focused item's or notes' current content into the instructions.

The chat renders tool results as proposal cards (Accept/Dismiss). `coach.accept`
applies a fix, or creates the lesson (via `addLessonContent`) or the unit; unit lessons are
created with `status: "building"` and filled by `coach.buildLesson`
(`buildLessonContent` in `convex/ai/lessonContent.ts`), retryable via
`rebuildLesson`. Accept/dismiss leave a `[note]` user message in the thread so
the coach knows what happened. The coach's system prompt includes the profile,
the current curriculum (with unit ids) and existing item keys so it extends
rather than duplicates. Content rules (meaning cards for every word, form cards
with one `___` gap crediting word + grammar item) live in `contentRules`.

Messages stream via `saveStreamDeltas` + `syncStreams`; the client uses
`useUIMessages(..., { stream: true })`. Prompt checks without UI:
`npx convex run coach:smokeTest '{"baseLang":"es","targetLang":"fr","prompt":"…"}'`
and `coach:smokeBuild`.

### AI agents (MCP server, `convex/mcp.ts`)

Learners can use their own AI assistant as the coach: an MCP server at
`<deployment>.convex.site/mcp` (stateless Streamable HTTP, protocol in
`convex/lib/mcpProtocol.ts`). Tools are defined in `convex/mcp.ts`, their data
access in `convex/mcpData.ts`.

- It covers what the coach can do (lessons, unit outlines, item, notes and
  card fixes, study material) plus editing: add/update/delete cards, update items,
  add to / remove from lessons, rename units and lessons, move lessons
  (to another unit and/or a `position`), reorder units (`update_unit`
  `position`). No
  deleting of lessons, units or items, and it never touches progress.
- Changes apply directly, not as `proposals`: the assistant is told to agree
  on them in its own conversation first. Creation shares the coach's helpers
  (`createLesson`, `createUnitFromOutline`); **when the coach gains an ability,
  add the matching tool**.
- Auth: personal tokens (`convex/apiTokens.ts`, only SHA-256 hashes stored)
  made on the AI agents page (`src/agents/AgentsPage.tsx`), sent as a bearer
  header or, for clients without headers, as `/mcp/t/<token>`. Every call runs
  as the token's owner, `userId` goes to internal functions that check
  ownership of every id, and the wishlist gate applies (`apiTokens.byHash`).
- Errors meant for the agent are `ConvexError`s with a string.
- `list_cards` includes each card's `stats` (answers, streak, `health`), so an
  agent can spot weak forms and suggest a drill or fix cards.
- Generated study material never overwrites notes or details written
  meanwhile (`study.saveGuide` / `saveDetails`).

Tests: `npm test` (`convex/mcp.test.ts`, convex-test).

### Translation challenge (`convex/translation.ts`, `src/lessons/TranslationLesson.tsx`)

1. `translation.next({ profileId, lessonId?, unitId? })` returns the pending
   exercise for that lesson or unit or creates one. In a lesson or unit it
   picks due items then the least recently reviewed of its items (never new
   items). In Everything it picks up to
   2 due items (previously reviewed first, then new ones shuffled) and decides
   whether the AI may introduce one new item (no targets, or few targets and
   ≥80% recent accuracy). Empty profiles bootstrap this way for any language
   pair.
2. `generate` (internal action) asks `GENERATE_MODEL` for the sentence
   (`convex/ai/translationAi.ts`), pre-renders TTS of the model answer, then
   `saveGenerated` keeps only target items the sentence really uses and upserts
   the new item.
3. Learner speaks (upload → `submitSpeech` → STT with `DEFAULT_STT_MODEL`) or
   types (`submitText`). `GRADE_MODEL` grades; speech rules say inaudible
   differences are never penalised (outcome `inaudible`, `needsTypedCheck`).
4. `saveAttempt` records evidence (inaudible → `exposure`), mistakes, marks the
   exercise answered and immediately creates the next pending exercise. A typed
   follow-up only settles items that were inaudible.
5. `contest` restores the failed items' schedules from `attempts.srsBefore`,
   logs `correct` evidence and decrements mistake counts.

LLM choices live in `convex/ai/models.ts`. Prompt checks without the UI:
`npx convex run translation:smokeTest '{"baseLang":"es","targetLang":"fr"}'`
(add `"answer"`, `"mode"`, `"prompt"`/`"answers"` or `"empty":true`).

Spaced repetition lives in `convex/lib/srs.ts` (small SM-2 variant, pure
functions, swappable for FSRS). `lookup` is a soft fail, `exposure` doesn't
reschedule.

### Sharing units (`convex/sharing.ts`, `convex/lib/scope.ts`, `src/lessons/ShareUnit.tsx`)

Only a unit's owner shares it, by email of an existing approved user, as a
**viewer** (practises, generates readings and sentences, fills in missing
study material) or an **editor** (also changes lessons, items and cards, via
the coach or MCP). It goes into the recipient's profile with the same
`baseLang` + `targetLang`: automatically when they have exactly one (also when
they create it later, `attachPendingShares`); with several it waits until
they pick one (`sharing.pendingForMe` shown as a prompt at the top of the nav
in each matching profile, `sharing.place`). A member can move it to another
matching profile from the sharing dialog (`place` again): lessons leave the
old profile, its items and progress stay there. The owner sees each share as
placed, `noProfile` or `choosing`.

- Units, lessons and study notes are single rows owned by the owner's
  profile. Items and cards hold progress, so each member has **copies in
  their own profile**: `syncMember` maps each owner item to the member's
  item with the same kind + key (an item they already had keeps its progress;
  otherwise a copy with `sourceItemId`), keeps the member's `lessonItems` rows
  equal to the owner's, and mirrors the owner's cards for the unit's items
  (`sourceCardId`, updated in place; dropped when the source is deleted;
  skipped if the member already had the same card).
- **The sync runs in steps** that schedule each other (lesson links ~300
  items at a time, then the owner's cards a page at a time, then a cleanup
  page over the member's cards): a real unit (16 lessons, ~1900 cards) blew
  Convex's 4096-reads-per-transaction limit as one mutation, and the member
  got nothing. Keep each step bounded. `unitShares.syncRequestedAt` marks a
  sync that is scheduled but not started, so a burst of changes (an MCP build
  of many lessons) queues one sync, not one per change. An editor who needs
  their copies at once (MCP `create_lesson` / `add_to_lesson`) gets
  `syncLessonNow` for that lesson.
- **Anything that changes a shared unit's content must trigger a sync**:
  `addLessonContent` does it for new content; otherwise call `scheduleSync(ctx,
  unitId)` or `scheduleSyncForItems(ctx, itemIds)` (study details, item and card
  edits, removing items, moving lessons, which also calls `unlinkMembers`).
- **Edits by an editor go to the owner's rows**: new lessons in a shared unit
  get the owner's `profileId` (`coach.createLesson`); item edits go through
  `editItem` / `itemEditTarget` (a copy → its source if the learner may edit
  it, else the copy, which then stops following the source); card edits
  through `cardEditTarget` (viewers can't change shared cards).
- Access: `unitRole(ctx, unit, profileId)` / `userUnitAccess(ctx, userId, unit)`
  return `owner` / `editor` / `viewer` / null; `canEdit` for changes.
  `units.getLesson` / `getUnit` return `access` (the user's profile for it and
  their role). MCP tools use the same rules (`ownUnit` / `ownLesson` with
  `"view"` or `"edit"`).
- Generated content: readings and answered sentences in a shared lesson or
  unit are listed for all members (`scopeContentProfiles`), with `mine` and
  `authorName`; others' sentences show prompt + model answer only (not their
  attempts). Reading answers to someone else's text go to `readingResults`
  and evidence to the reader's own items (`reading.submit` takes `profileId`).
- UI: a people icon next to shared units in the nav (owner: member count;
  member: Viewer/Editor badge) opens the sharing dialog; the unit page has a
  Share button. Leaving or being removed deletes the member's lesson links;
  their items and progress stay.
- Tests: `convex/sharing.test.ts`.

### Voice (`convex/ai/voice.ts`, `convex/tts.ts`, `src/voice/`)

Lesson STT/TTS goes through the AI Gateway (`convex/ai/voice.ts`); all lesson
TTS is cached in `ttsCache` via `cachedSpeech`. The admin Voice lab can also
call ElevenLabs directly (`convex/ai/elevenlabs.ts`, own key in
`ELEVENLABS_API_KEY`) for TTS with a language code and Scribe with per-word
confidence. Details and model findings: `docs/voice.md`.

### Ordering (`convex/lib/order.ts`)

- A profile's units are its own units and the units shared with it, in one
  sequence: own units by `units.order`, shared ones by `unitShares.order` (the
  member's placement), both in the same number space per profile.
  `profileUnits` returns that sequence; the sidebar (`units.tree`), MCP
  `get_curriculum` and the coach's context all use it. Shares placed before
  ordering existed have no `order` and sort last; placing a share in a profile
  puts it at the end.
- Lesson order (`lessons.order`) belongs to the unit, so it's the same for
  every member.
- `units.moveUnit` (any member, in their own profile) and `units.moveLesson`
  (owner and editors) take a 0-based target index and renumber the list 1..n;
  MCP `update_unit` / `update_lesson` take a 1-based `position`.

## Backend conventions

- Read `convex/_generated/ai/guidelines.md` before writing Convex code.
- Auth: `requireUserId` / `requireProfile` / `requireItem` in
  `convex/lib/auth.ts`. Never accept a user id as an argument; every public
  function that takes a `profileId` or `itemId` must go through these.
  Lessons and units can be shared, so check them with `scopeItemIds` /
  `unitRole` / `userUnitAccess` from `convex/lib/scope.ts`, never by comparing
  `lesson.profileId` with the caller's profile.
- Wishlist gate: `requireUserId` (and so `requireProfile`/`requireItem`)
  rejects users who aren't approved yet. Public actions must start with
  `requireUserIdInAction` instead of a bare `getAuthUserId`, or wishlisted
  users could run paid AI calls. `requireSignedInUserId` skips the gate; use it
  only for what the waiting page needs (UI locale).
- Admin-only features: hide in the UI via `api.admin.me` **and** enforce on the
  server (`requireAdmin` in queries/mutations; actions check
  `internal.admin.checkAdmin`, see `convex/voiceLab.ts`).
- Time-dependent queries take `now` from the client (rounded to the minute)
  instead of calling `Date.now()` — see `items.due`.
- Lists are bounded (`.take(n)`), no `.collect()`.
- Starter content per language pair: `convex/seeds/` (`STARTER_SETS`, keyed
  like `fr-es` = target-base), added via `items.addStarterSet`; idempotent.

## URLs and navigation

The URL path decides what's shown, so every page can be linked to and the
browser's back/forward buttons work. `src/lib/routes.ts` defines the paths
(`parseRoute`, `profilePath`); `src/lib/router.ts` is a small history-API
router (`usePath`, `navigate`) and `src/lib/Link.tsx` an `<a>` that navigates
in-app. Use `Link` for anything that changes page, so it can be opened in a
new tab.

- `/` redirects to the active profile. `/p/<profileId>` is Everything,
  `/p/<profileId>/lessons/<lessonId>` a lesson,
  `/p/<profileId>/units/<unitId>` a whole unit, and a practice mode is a
  further segment (`/flashcards`, `/say`, `/reading`, `/sentences`,
  `/passive-cards`, `/passive-study`, `/drill`). Also `/profiles/new`, `/agents`,
  `/lab` and `/wishlist` (admin).
- Opening another profile's URL makes it the active profile. Unknown paths,
  profiles the user doesn't own and lessons or units that don't exist (or
  belong to another profile) redirect to a valid page; `units.getLesson` and
  `units.getUnit` take a plain string and return null for those instead of
  throwing.
- In the left panel (`src/lessons/LessonNav.tsx`) a unit's header opens the
  unit page and its chevron collapses the unit. Collapsed units are
  remembered per profile in `localStorage` (`tutor.collapsedUnits.<profileId>`);
  without a choice, closed units start collapsed. A collapsed unit still shows
  the lesson that's open and its due count.
- On phones (below `md`) the left panel sits above the page, so it is folded
  into one button showing where the learner is (unit · lesson); tapping
  opens the list, and following a link in it folds it again. Pending share
  invitations stay visible outside the fold. The app shell clips horizontal
  overflow (`overflow-x-clip`) as a backstop; wide content (tables, inputs,
  long words) should still shrink or scroll inside its own box (`min-w-0`,
  `overflow-x-auto`, `break-words`).
- Units and lessons are reordered by drag and drop in the left panel
  (`src/lessons/Sortable.tsx`, @dnd-kit): a grip handle appears on hover
  (always on touch screens) so the row itself still navigates; keyboard works
  via the handle, with localized screen-reader announcements. Moves are
  applied optimistically to the cached `units.tree`. Lessons of a unit shared
  as a viewer, and of a collapsed unit, can't be dragged.
- The coach panel is not in the URL (it overlays whatever page is open).
- GitHub Pages has no SPA fallback, so `npm run build` copies `index.html` to
  `404.html`, which Pages serves for deep links. PostHog records a pageview
  per navigation (`capture_pageview: 'history_change'`).

## Frontend data loading

Import `useQuery` from `src/lib/useQuery.ts`, not `convex/react`. It's the
convex-helpers cached hook (`ConvexQueryCacheProvider` in `src/main.tsx`):
subscriptions stay alive ~5 min after unmounting, so navigating back to a view
renders its data at once instead of flashing empty. `useStableQuery` also keeps
the previous result while new args load; use it only when args refine the same
data (the per-minute `now` passed to `units.tree`), never when they pick
different data (an id).

## Analytics (PostHog)

- Frontend: `src/lib/posthog.ts` inits `posthog-js` (autocapture, pageviews,
  unhandled errors) when `VITE_POSTHOG_KEY` + `VITE_POSTHOG_HOST` are set.
  The project is on PostHog EU; `VITE_POSTHOG_HOST` is the shared lessismore
  reverse proxy `https://wieprz.lessismore.studio/eu` (gets past ad blockers),
  and `ui_host` is pinned to `https://eu.posthog.com`.
  Custom events go through `track(event, props)`; `App.tsx` identifies the
  user by Convex user id (+ email), `SignOut` resets. Event names are
  snake_case (`flashcard_answered`, `coach_proposal_accepted`, ...).
- Backend LLM analytics: `convex/lib/posthogAi.ts` builds `$ai_generation` /
  `$ai_span` events (model, tokens, latency, full prompt and output:
  `privacyMode` is deliberately off). AI functions in `convex/ai/` take an
  optional `AiContext`
  (`createAiContext({ scheduler: ctx.scheduler, distinctId: userId })`); pass
  one from any new AI call. Capturing only schedules `analytics.capture`,
  which sends the event in its own action: a fire-and-forget fetch is dropped
  when the calling function returns, and awaiting PostHog there would delay
  the learner. Uses `posthog-node/edge` because the Node build doesn't run in
  Convex's default runtime.
- Server keys `POSTHOG_PROJECT_TOKEN` / `POSTHOG_HOST` live in the Convex
  deployment env (`npx convex env set`), not `.env.local`.

## Deployments

- Convex dev: `tangible-armadillo-223` (used by `npx convex dev` and
  `.env.local`). Convex prod: `optimistic-flamingo-906`.
- Frontend: GitHub Pages, serving tutor.lessismore.studio (custom domain set
  in the repo's Pages settings; `public/CNAME` mirrors it). Every push to
  `main` runs `.github/workflows/deploy.yml`: tests, then
  `npx convex deploy --cmd 'npm run build'` with the prod `CONVEX_DEPLOY_KEY`
  (repo secret), which pushes functions to prod and injects the prod
  `VITE_CONVEX_URL`, then publishes `dist`. Never set `VITE_CONVEX_URL` by
  hand. A failed test or Convex deploy stops the frontend from publishing.
- Prod Convex env: `JWT_PRIVATE_KEY`, `JWKS` (own keys, not dev's) and
  `SITE_URL=https://tutor.lessismore.studio`, plus `POSTHOG_PROJECT_TOKEN` /
  `POSTHOG_HOST`, and `FORWARD_EMAIL_PASSWORD` (generated password of the
  forwardemail.net alias tutor@lessismore.studio) / `NOTIFY_EMAIL` (where
  wishlist sign-up emails go; unset = no email), and `AUTH_GOOGLE_ID` /
  `AUTH_GOOGLE_SECRET` (dev and prod both need them). The OAuth client "Tutor"
  lives in the shared Google Cloud project `less-is-more-studio` (one client
  per studio app, accounts separate per app); redirect URIs
  `https://tangible-armadillo-223.eu-west-1.convex.site/api/auth/callback/google`
  and `https://optimistic-flamingo-906.convex.site/api/auth/callback/google`.
  Privacy policy and terms: lessismore.studio/privacy and /terms. The workflow reads
  `VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST` from repo variables (`vars`).

## Languages and localization

- `convex/lib/languages.ts` is the single list, imported by both backend and
  frontend: UI locales (`en`, `es`, `pl`), base languages (= UI locales),
  learned languages (starting set: en, es, fr, it, de, pt, pl, ja — add entries
  to extend; each has a `script`).
- UI strings: i18next (`src/i18n/`), catalogs in `src/i18n/locales/{en,es,pl}.json`.
  **Every UI string goes through `t()` and must exist in all three catalogs.**
  Polish needs `_one/_few/_many/_other` plural keys, Spanish `_one/_many/_other`.
- UI locale is a user setting (`userSettings.uiLocale`, mirrored in
  `localStorage` for the signed-out screen), independent of a profile's
  `baseLang`. Language names come from `Intl.DisplayNames`, not catalogs.

## Product decisions to respect

- The learner is in control: they choose focus, can skip, contest grades,
  mark things known, edit their item list.
- Units/goals (not built yet) are **never auto-finished**. The learner writes
  their own definition of done; the coach may suggest one and show evidence;
  only the learner closes or reopens a unit.
- Pronunciation: transcription models "fix" learner speech toward the likely
  correct sentence, so a clean transcript is not proof of good pronunciation.
  Prefer context-free checks (minimal pairs), per-word confidence when
  available, and learner-judged shadowing.
- In French many grammar errors are inaudible (parle/parles/parlent); spoken
  grading should flag inaudible items and follow up with typed input.

## Legacy

The original hardcoded games were removed from the app; their full content is
archived in `docs/suggested-lessons/` (source in git history at `f7a14bf`) so
they can be recreated as suggested lessons.
