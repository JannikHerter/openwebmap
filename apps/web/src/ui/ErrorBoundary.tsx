import { Component, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";

/**
 * Keeps the rest of the app (above all the map) when one part fails: a view whose file can't
 * be loaded (offline, a new release) or a bug while drawing it. React's `lazy` remembers a
 * failed load, so trying again means reloading the page.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; inline?: boolean; onFail?: () => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error("view failed", error);
    this.props.onFail?.();
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={this.props.inline ? "status error" : "radar-bar view-failed"} role="alert">
        <span>{t("viewFailed")}</span>{" "}
        <button type="button" className="link-button" onClick={() => window.location.reload()}>
          {t("reload")}
        </button>
      </div>
    );
  }
}
