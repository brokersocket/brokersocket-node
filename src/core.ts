// What a call does with one attempt's result, and whether it may try again. No I/O here.

import type { AttemptResult } from "./attempt.js";
import { APIConnectionError, APIError, type BrokersocketError, InvalidRequest, isRecord } from "./errors.js";
import { type ErrorClass, policyFor, type Step, unknownCodePolicy } from "./policy.js";
import { isRecordedRequest, type TradeRequest, tradeRequestFrom } from "./trade-request.js";

/**
 * - `trade`: a keyed trade call. Its answer is a recorded request, unless the call's spec says its
 *   2xx answer is the operation's own JSON.
 * - `lookup`: `requests.get`. Its answer is a recorded request; the call is safe to repeat.
 * - `read`: any other call that is safe to repeat. Its answer is the JSON as it is.
 * - `write`: a copier, webhook, rules, journal or hosted EA change, or a file sent to the compile or
 *   upload service. It has no key, so it is sent once: its answer is the JSON as it is, and a failure
 *   is raised as it is, never retried, whatever it says.
 */
export type CallKind = "trade" | "lookup" | "read" | "write";

export type Verdict =
  | { kind: "request"; request: TradeRequest }
  | { kind: "json"; value: unknown }
  | { kind: "bytes"; bytes: Uint8Array }
  /** Try again if retries and time allow. `limit`: at most this many retries for `reason`. */
  | {
      kind: "retry";
      error: BrokersocketError;
      maybeSent: boolean;
      retryAfterMs: number | null;
      reason: string;
      limit?: number;
    }
  | { kind: "stop"; error: BrokersocketError; maybeSent: boolean };

/** Nominal waits before each retry: 0.5 s doubling, capped at 8 s (or `capMs`). */
export function backoffMs(retry: number, random: number, capMs = 8000): number {
  const nominal = Math.min(500 * 2 ** (retry - 1), capMs);
  return nominal * (0.5 + random * 0.5);
}

/** A Retry-After header in whole seconds, as milliseconds; null when absent or not whole seconds. */
export function retryAfterMs(headers: Headers): number | null {
  const value = headers.get("retry-after")?.trim();
  return value && /^\d+$/.test(value) ? Number(value) * 1000 : null;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text === "") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * `documented`: for a trade call, the error codes its operation documents. A known code a trade call
 * doesn't document is read as an unknown one (a 5xx may have reached the host), keeping its error
 * class: nothing in the document says that answer recorded nothing.
 *
 * `returnsJson`: a trade call whose 2xx answer is the operation's own JSON, not a recorded request.
 * Its failures keep the trade call's path, so a maybe-sent answer still ends as OutcomeUnknown.
 */
export function interpret(
  result: AttemptResult,
  call: CallKind,
  idempotencyKey?: string,
  documented?: ReadonlySet<string>,
  returnsJson = false,
): Verdict {
  const verdict = interpretAnswer(result, call, idempotencyKey, documented, returnsJson);
  // A change with no key can't be told apart from a second one: even a refusal that says nothing
  // happened (a rate limit) is the caller's to send again.
  if (call === "write" && verdict.kind === "retry") {
    return { kind: "stop", error: verdict.error, maybeSent: verdict.maybeSent };
  }
  return verdict;
}

function interpretAnswer(
  result: AttemptResult,
  call: CallKind,
  idempotencyKey: string | undefined,
  documented: ReadonlySet<string> | undefined,
  returnsJson: boolean,
): Verdict {
  const trade = call === "trade";
  const expectsRequest = call === "lookup" || (trade && !returnsJson);
  if (result.kind === "no_connection") {
    return { kind: "retry", error: result.error, maybeSent: false, retryAfterMs: null, reason: "network" };
  }
  if (result.kind === "lost") {
    return { kind: "retry", error: result.error, maybeSent: trade, retryAfterMs: null, reason: "network" };
  }

  const { status, headers } = result;
  const wait = retryAfterMs(headers);
  const malformed = (text: string, body: unknown, message: string): Verdict => ({
    kind: "retry",
    error: new APIError({ status, code: null, body, raw: text, message: `${status}: ${message}` }),
    maybeSent: trade,
    retryAfterMs: wait,
    reason: "malformed",
  });

  if (result.kind === "unreadable") {
    // The connection failed part way through the answer: what arrived is kept, with the status.
    const error = new APIConnectionError(`${status}: the answer's body could not be read to the end`, {
      status,
      raw: result.partial,
    });
    return { kind: "retry", error, maybeSent: trade, retryAfterMs: wait, reason: "malformed" };
  }

  const { text, bytes } = result;
  if (bytes) return { kind: "bytes", bytes };
  const parsed = parseJson(text);
  const body = parsed.ok ? parsed.value : undefined;

  if (expectsRequest && isRecordedRequest(body)) {
    const details = idempotencyKey === undefined ? { httpStatus: status } : { httpStatus: status, idempotencyKey };
    return { kind: "request", request: tradeRequestFrom(body, details) };
  }
  if (status >= 200 && status < 300) {
    if (!parsed.ok) return malformed(text, undefined, "the answer is not JSON");
    if (expectsRequest) return malformed(text, body, "the answer is not a recorded request");
    return { kind: "json", value: body };
  }
  if (status === 400 && text === "") {
    const error = new InvalidRequest({
      status,
      code: null,
      body: undefined,
      raw: text,
      message: "400: the API refused the request (a ticket in the path that isn't a whole number)",
    });
    return { kind: "stop", error, maybeSent: false };
  }
  if (status === 403 && /^error code: 1010\b/.test(text.trim())) {
    const error = new APIError({
      status,
      code: null,
      body: undefined,
      raw: text,
      message: "403: Cloudflare refused this client before the API saw the call (error code: 1010)",
    });
    return { kind: "stop", error, maybeSent: false };
  }
  if (!isRecord(body) || typeof body.error !== "string") {
    return malformed(text, body, parsed.ok ? "the answer has no error code" : "the answer is not the API's JSON");
  }

  const code = body.error;
  const policy = policyFor(code, status);
  const undocumented = trade && documented !== undefined && !documented.has(code);
  const step: Step = undocumented ? unknownCodePolicy(status).trade : trade ? policy.trade : policy.safe;
  const errorClass: ErrorClass = (trade && policy.tradeError) || policy.error;
  const error = new errorClass({ status, code, body, raw: text, retryAfter: wait === null ? null : wait / 1000 });
  switch (step) {
    case "stop":
      return { kind: "stop", error, maybeSent: false };
    case "retry":
      return { kind: "retry", error, maybeSent: false, retryAfterMs: wait, reason: code };
    case "retry_once":
      return { kind: "retry", error, maybeSent: false, retryAfterMs: wait, reason: code, limit: 1 };
    case "retry_after":
      return wait === null
        ? { kind: "stop", error, maybeSent: false }
        : { kind: "retry", error, maybeSent: false, retryAfterMs: wait, reason: code };
    case "maybe_sent":
      return { kind: "retry", error, maybeSent: true, retryAfterMs: wait, reason: code };
    case "recorded":
      // The code says the body is a recorded request, but it isn't one.
      return malformed(text, body, "the answer is not a recorded request");
  }
}
