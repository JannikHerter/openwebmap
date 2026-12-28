import { useCallback, useEffect, useState } from "react";

/**
 * Per-device persistence in localStorage. OpenWebMap has no accounts: saved places and
 * history never leave the browser.
 */
export function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`owm:${key}`);
    if (!raw) return fallback;
    const last = parsed.get(key);
    if (last?.raw === raw) return last.value as T;
    const value = JSON.parse(raw) as T;
    parsed.set(key, { raw, value });
    return value;
  } catch {
    return fallback;
  }
}

/**
 * What was read or written last, by key: thousands of saved places are parsed once, not by every view
 * that shows them after every change. (So such a value is shared: never change it in place.)
 */
const parsed = new Map<string, { raw: string; value: unknown }>();

/** False when the storage is full or disabled: the app still works, it just doesn't remember. */
export function writeStored<T>(key: string, value: T): boolean {
  try {
    const raw = JSON.stringify(value);
    localStorage.setItem(`owm:${key}`, raw);
    parsed.set(key, { raw, value });
    window.dispatchEvent(new CustomEvent("owm-storage", { detail: key }));
    return true;
  } catch {
    return false;
  }
}

/** The setter returns what `writeStored` does: whether it is kept. */
export function useStored<T>(
  key: string,
  fallback: T,
): [T, (value: T | ((prev: T) => T)) => boolean] {
  const [value, setValue] = useState<T>(() => readStored(key, fallback));

  // biome-ignore lint/correctness/useExhaustiveDependencies: fallback is a default value, only the key matters
  useEffect(() => {
    const onChange = (e: Event) => {
      if ((e as CustomEvent<string>).detail === key) setValue(readStored(key, fallback));
    };
    // another tab of the app changed it
    const onOtherTab = (e: StorageEvent) => {
      if (e.key === `owm:${key}`) setValue(readStored(key, fallback));
    };
    window.addEventListener("owm-storage", onChange);
    window.addEventListener("storage", onOtherTab);
    return () => {
      window.removeEventListener("owm-storage", onChange);
      window.removeEventListener("storage", onOtherTab);
    };
  }, [key]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fallback is a default value, only the key matters
  const update = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved =
        typeof next === "function" ? (next as (prev: T) => T)(readStored(key, fallback)) : next;
      const kept = writeStored(key, resolved);
      setValue(resolved);
      return kept;
    },
    [key],
  );

  return [value, update];
}
