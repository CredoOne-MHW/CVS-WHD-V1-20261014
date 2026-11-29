/**
 * The languages Sarvam's `app_overrides.initial_language_name` accepts, exactly as their schema spells
 * them. Shared so the page offers the same thirteen the server will accept — a list in two places drifts,
 * and the symptom would be a language that looks selectable and is refused.
 */
export const SARVAM_LANGUAGES = [
  "English",
  "Hindi",
  "Bengali",
  "Marathi",
  "Gujarati",
  "Punjabi",
  "Tamil",
  "Telugu",
  "Kannada",
  "Malayalam",
  "Odia",
  "Assamese",
  "Sanskrit",
] as const;
export type SarvamLanguage = (typeof SARVAM_LANGUAGES)[number];
