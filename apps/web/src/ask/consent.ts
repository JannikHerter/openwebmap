import { useStored } from "../lib/storage.ts";

/**
 * Whether a question may go to the language model without asking each time. On this device only,
 * like every setting; unset: ask.
 */
export type ModelConsent = "always" | "never" | "ask";

const isChoice = (value: unknown): value is ModelConsent => value === "always" || value === "never";

export function useModelConsent(): [ModelConsent, (choice: ModelConsent) => void] {
  const [stored, setStored] = useStored<ModelConsent>("ask-model", "ask");
  return [isChoice(stored) ? stored : "ask", setStored];
}
