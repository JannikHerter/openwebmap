// Node's navigator reports the host's locale. Match Playwright before i18n.ts reads it
// at import time. Without navigator, i18n.ts already falls back to English.
if (typeof navigator !== "undefined") {
  Object.defineProperties(navigator, {
    language: { value: "en-US", configurable: true },
    languages: { value: Object.freeze(["en-US"]), configurable: true },
  });
}
