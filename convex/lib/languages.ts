import { v } from "convex/values";

// Shared by the backend and the frontend (src/ imports this file directly).

export const UI_LOCALES = ["en", "es", "pl"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const uiLocaleValidator = v.union(
  v.literal("en"),
  v.literal("es"),
  v.literal("pl"),
);

// Languages a learner can learn *from*. Kept equal to the UI locales so the
// app chrome and AI-generated explanations can share a language.
export const BASE_LANGUAGES: readonly string[] = UI_LOCALES;

export type Script = "latin" | "japanese";

// Starting set of learned languages; add entries here to support more.
// `accents`: letters offered as buttons next to typed answers.
export const TARGET_LANGUAGES: readonly { code: string; script: Script; accents?: string }[] = [
  { code: "en", script: "latin" },
  { code: "es", script: "latin", accents: "á é í ó ú ü ñ ¿ ¡" },
  { code: "fr", script: "latin", accents: "é è ê ë à â î ï ô û ù ç œ" },
  { code: "it", script: "latin", accents: "à è é ì ò ù" },
  { code: "de", script: "latin", accents: "ä ö ü ß" },
  { code: "pt", script: "latin", accents: "á â ã à é ê í ó ô õ ú ç" },
  { code: "pl", script: "latin", accents: "ą ć ę ł ń ó ś ź ż" },
  { code: "ja", script: "japanese" },
];

export function accentsFor(code: string): string[] {
  return TARGET_LANGUAGES.find((l) => l.code === code)?.accents?.split(" ") ?? [];
}

export function isBaseLanguage(code: string) {
  return BASE_LANGUAGES.includes(code);
}

export function isTargetLanguage(code: string) {
  return TARGET_LANGUAGES.some((l) => l.code === code);
}
