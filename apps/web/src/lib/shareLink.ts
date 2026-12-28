import { t } from "./i18n.ts";

type SetCopied = (copied: boolean) => void;

export async function shareLink(url: string, title: string, setCopied: SetCopied) {
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  await copyText(url, setCopied);
}

export async function copyText(text: string, setCopied: SetCopied, label?: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard access may be missing or denied. Offer the text to copy by hand.
    window.prompt(label ?? t("copyThisLink"), text);
    return;
  }
  setCopied(true);
  setTimeout(() => setCopied(false), 2000);
}
