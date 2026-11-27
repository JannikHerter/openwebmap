import { useEffect, useState } from "react";
import { readStored, useStored } from "./storage.ts";

/** Colour scheme: follow the device, or always light or dark (stored on this device). */
export type ThemeChoice = "auto" | "light" | "dark";

const KEY = "theme";

function parseTheme(value: unknown): ThemeChoice {
  return value === "light" || value === "dark" ? value : "auto";
}

function systemDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function readTheme(): ThemeChoice {
  return parseTheme(readStored<unknown>(KEY, "auto"));
}

/** Whether the app draws dark now: the stored choice, or the device's scheme for "auto". */
export function isDark(choice: ThemeChoice = readTheme()): boolean {
  return choice === "auto" ? systemDark() : choice === "dark";
}

export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [stored, setStored] = useStored<unknown>(KEY, "auto");
  return [parseTheme(stored), setStored];
}

/** Dark or not, following the setting and, for "auto", changes of the device's scheme. */
export function useDark(): boolean {
  const [choice] = useTheme();
  const [system, setSystem] = useState(systemDark);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onChange = () => setSystem(media.matches);
    media?.addEventListener("change", onChange);
    return () => media?.removeEventListener("change", onChange);
  }, []);
  return choice === "auto" ? system : choice === "dark";
}
