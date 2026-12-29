export function jsonGetter(userAgent: string, defaultTimeoutMs: number) {
  return async (url: string, timeoutMs = defaultTimeoutMs): Promise<unknown> => {
    const res = await fetch(url, {
      headers: { "user-agent": userAgent, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return res.json();
  };
}
