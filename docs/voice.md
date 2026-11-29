# Voice (speech-to-text and text-to-speech)

All voice calls go through `convex/ai/voice.ts`, which calls the Convex AI
Gateway HTTP API directly (`/v1/audio/transcriptions`, `/v1/audio/speech`)
with `getServiceToken("ai-gateway")`. The gateway's voice API is **alpha**, so
keep request/response handling in that one file. Model and voice candidates
live in `convex/lib/voices.ts` (plain data, imported by the frontend too).

The admin-only **Voice lab** tab (`src/voice/VoiceLab.tsx`, backend `convex/voiceLab.ts`)
lets you record yourself and compare transcription models side by side, and
try TTS voices. `voiceLab:smokeTest` (internal) checks the gateway without a
microphone:

```sh
npx convex run voiceLab:smokeTest '{"text":"Je voudrais un café.","language":"fr"}'
```

## Direct ElevenLabs (2026-11-29)

`@elevenlabs/elevenlabs-js` with our own key: Convex env var
`ELEVENLABS_API_KEY` (set on dev and prod). The local `.env` copy (gitignored)
is only for CLI use; Convex never reads it. `convex/lib/elevenlabs.ts` makes
the client; `convex/ai/elevenlabs.ts` (`"use node"`) has internal `speak` and
`transcribe` actions. So far only the **Voice lab** uses them: model ids
prefixed `elevenlabs-direct/` (`ELEVENLABS_DIRECT_*` in `convex/lib/voices.ts`)
route there instead of the gateway.

- TTS: `eleven_v4`, `eleven_flash_v2_5`, `eleven_multilingual_v2` with premade
  voices Alice and George. Sends `languageCode` (target language), except to
  multilingual v2, which doesn't support it. Premade voices only: the free
  plan can't use Voice Library voices (402), and old tutorial voices like
  Rachel (the gateway entry's `21m00Tcm4TlvDq8ikWAM`) are retired.
- STT: `scribe_v3`, `scribe_v2`, with word timestamps and **per-word
  confidence** (`exp(logprob)`), which the gateway drops. The lab marks words
  below 60 % in red.
- The account is on the **free plan** (10,000 characters/month as of
  2026-11-29). Free-plan output has no commercial licence; upgrade before
  using it in lessons.

## TTS cache

`convex/tts.ts` `cachedSpeech(ctx, text, lang, voice)` renders a clip once
per (target language, model, voice, text) and stores it in `ttsCache`, shared across learners, so
cards in shared units cost one TTS call in total. Card pronunciations and
translation model answers use it. Reading read-aloud audio is kept on the
reading row instead (one text per row, already shared with unit members).
Changing a language's default voice in `convex/lib/voices.ts` re-renders
clips on demand. The language is in the key because multilingual voices
(Gemini, ElevenLabs) serve several languages; the gateway's `/audio/speech`
has no language field, so the model still guesses the language from the text.

## Open

- Pass a language hint to TTS (needs a direct provider, e.g. ElevenLabs'
  `languageCode`); short Polish words on Gemini may get the wrong accent.

- Re-check the default per target language as more languages get used.
