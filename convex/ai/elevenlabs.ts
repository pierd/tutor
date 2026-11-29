"use node";

import { internalAction } from "../_generated/server";
import { v } from "convex/values";
import { elevenlabs } from "../lib/elevenlabs";
import { audioFormat, type Transcript } from "./voice";

// Direct ElevenLabs calls (not through the AI Gateway), used by the Voice lab.
// Unlike the gateway, this can send a language code to TTS and returns
// per-word confidence from Scribe.

// Models without language enforcement reject or ignore `languageCode`.
const NO_LANGUAGE_CODE = new Set(["eleven_multilingual_v2"]);

export const speak = internalAction({
  args: { text: v.string(), model: v.string(), voice: v.string(), language: v.optional(v.string()) },
  handler: async (_ctx, { text, model, voice, language }): Promise<ArrayBuffer> => {
    const stream = await elevenlabs().textToSpeech.convert(voice, {
      text,
      modelId: model,
      outputFormat: "mp3_44100_128",
      ...(language && !NO_LANGUAGE_CODE.has(model) && { languageCode: language }),
    });
    return await new Response(stream).arrayBuffer();
  },
});

export const transcribe = internalAction({
  args: {
    storageId: v.id("_storage"),
    mediaType: v.string(),
    model: v.string(),
    language: v.optional(v.string()),
  },
  handler: async (ctx, { storageId, mediaType, model, language }): Promise<Transcript> => {
    const blob = await ctx.storage.get(storageId);
    if (blob === null) throw new Error("Recording file missing");
    const file = new File([await blob.arrayBuffer()], `recording.${audioFormat(mediaType)}`, { type: mediaType });
    const result = await elevenlabs().speechToText.convert({
      modelId: model,
      file,
      timestampsGranularity: "word",
      tagAudioEvents: false,
      ...(language && { languageCode: language }),
    });
    if (!("text" in result) || !("words" in result)) throw new Error("Unexpected multichannel transcript");
    return {
      text: result.text.trim(),
      words: result.words
        .filter((w) => w.type === "word")
        .map((w) => ({ word: w.text, start: w.start, end: w.end, confidence: Math.exp(w.logprob) })),
      costUsd: null,
      rawJson: JSON.stringify(result).slice(0, 4000),
    };
  },
});
