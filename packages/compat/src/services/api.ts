import { env, tell } from "../base/env.ts";
import { reportAsync } from "../base/event.ts";

const TIMEOUT_MS = 20_000;

export class HttpError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

/** Something a site asks for that we don't do: it hears `REQUEST_DENIED`, and why in the console. */
export class Refused extends Error {}
/** An option that would change the answer mustn't be left out in silence. */
export function refuse(message: string): never {
  tell(message);
  throw new Refused(message);
}

/** One question to our server: no cookies, and not which page asks. */
export async function ask<T>(
  path: string,
  params: Record<string, string | number | undefined>,
): Promise<T> {
  const url = new URL(path, env.origin);
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await response.json().catch(() => undefined);
  if (!response.ok) throw new HttpError(response.status, body);
  return body as T;
}

/** A status of the API for a question that went wrong. */
export function statusOf(error: unknown): string {
  if (error instanceof HttpError) {
    if (error.status === 429) return "OVER_QUERY_LIMIT";
    if (error.status === 400) return "INVALID_REQUEST";
    // (404: this server doesn't offer that service)
    if (error.status === 403 || error.status === 404) return "REQUEST_DENIED";
  }
  if (error instanceof Refused) return "REQUEST_DENIED";
  return "UNKNOWN_ERROR";
}

/** The rejection of a promise from a service. */
export class MapsRequestError extends Error {
  readonly code: string;
  constructor(service: string, code: string) {
    super(`${service}: ${code}`);
    this.name = "MapsRequestError";
    this.code = code;
  }
}

/** A callback of the site, away from our own flow. */
export function call(callback: unknown, ...args: unknown[]) {
  if (typeof callback !== "function") return;
  try {
    callback(...args);
  } catch (error) {
    reportAsync(error);
  }
}

/**
 * The two ways the API's services answer: a callback with a status, and a promise that fails when
 * the status isn't fine. A page that only gave a callback hears nothing of a failed promise.
 */
export function answer<T>(
  service: string,
  work: Promise<{ status: string; result: T; callbackResult?: unknown }>,
  callback: unknown,
): Promise<T> {
  const promise = work.then(({ status, result, callbackResult }) => {
    call(callback, callbackResult === undefined ? result : callbackResult, status);
    if (status !== "OK") throw new MapsRequestError(service, status);
    return result;
  });
  if (typeof callback === "function") promise.catch(() => {});
  return promise;
}
