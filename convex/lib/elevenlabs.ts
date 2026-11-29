"use node";

import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";

// Direct ElevenLabs client for Node actions (import only from "use node"
// files). The key lives in the Convex env var ELEVENLABS_API_KEY; the SDK
// reads it from process.env. Server-side only, never ship it to the browser.
let client: ElevenLabsClient | undefined;

export function elevenlabs(): ElevenLabsClient {
  if (!process.env.ELEVENLABS_API_KEY) {
    throw new Error("ELEVENLABS_API_KEY is not set on this Convex deployment");
  }
  client ??= new ElevenLabsClient();
  return client;
}
