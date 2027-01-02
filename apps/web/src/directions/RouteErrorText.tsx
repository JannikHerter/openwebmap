import { type MessageKey, t } from "../lib/i18n.ts";
import { useOnline } from "../offline/online.ts";

/** Reconnecting changes the explanation. Only a user retry should request a new trip. */
export function RouteErrorText({ message }: { message: MessageKey }) {
  return t(useOnline() ? message : "routeOffline");
}
