/**
 * An error's message with the reason behind it. Node's fetch says only "fetch failed", whether the
 * host is unknown, refuses or never answers: that is in its cause.
 */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  const why = typeof cause?.code === "string" ? cause.code : cause?.message;
  return typeof why === "string" && why && !err.message.includes(why)
    ? `${err.message} (${why})`
    : err.message;
}
