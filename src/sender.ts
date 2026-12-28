// The shared HTTP sender: request options, the idempotency key, and the retry loop.

import { type AttemptResult, attempt, type FetchLike, type HttpRequest } from "./attempt.js";
import { backoffMs, type CallKind, interpret } from "./core.js";
import { BrokersocketError, OutcomeUnknown } from "./errors.js";
import { OPERATIONS, type OperationId } from "./generated/tables.js";

/** Time for retries and waits. Replace it in tests so nothing really waits. */
export interface Clock {
  /** Milliseconds, from any fixed point. */
  now(): number;
  /** Resolves after `ms`; rejects with `signal.reason`, unchanged, if the signal aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Options every call takes, as its last argument. */
export interface CallOptions {
  /** Aborting it stops the call: the abort reason is thrown as it is, and nothing more is sent. */
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

/** Options the keyed calls take, as their last argument. */
export interface TradeCallOptions extends CallOptions {
  /**
   * The key that makes the call safe to repeat. By default each call makes its own (a UUID). Make
   * one with newKey() and save it before sending to survive a crash or a cancellation.
   */
  idempotencyKey?: string;
}

/** What one call sends. */
export interface CallSpec {
  call: CallKind;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** From the base URL, such as `/v1/copiers`. For a `service` call, the whole URL. */
  path: string;
  /** Sent as JSON. */
  body?: unknown;
  /** For a trade call: the operation, whose documented error codes decide how a refusal is read. */
  operation?: OperationId;
  /** For a trade call: codes its operation documents that this call reads as unknown ones (maybe sent). */
  readAsUnknown?: readonly string[];
  /**
   * For a keyed call whose 2xx answer is the operation's own JSON, not a recorded request (such as
   * closing all positions, which answers with its outcome, or connecting a partner's account).
   * Failures keep the trade call's path.
   */
  successJson?: boolean;
  /** The 2xx answer is a file: the call returns its raw bytes. */
  successBytes?: boolean;
  /**
   * A call to the compile or upload service instead of the API. The API key is never sent to them:
   * `grant` is the call's only credential, and null when the URL is one itself. `body` is sent as it is.
   */
  service?: { grant: string | null; body?: Uint8Array | FormData };
}

/** The real clock and the runtime details the clients share. */
export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

export function runtimeName(): string {
  const scope = globalThis as {
    Bun?: { version?: string };
    Deno?: { version?: { deno?: string } };
    process?: { versions?: { node?: string } };
    navigator?: { userAgent?: string };
  };
  if (scope.Bun?.version) return `bun/${scope.Bun.version}`;
  if (scope.Deno?.version?.deno) return `deno/${scope.Deno.version.deno}`;
  if (scope.process?.versions?.node) return `node/${scope.process.versions.node}`;
  return scope.navigator?.userAgent ?? "unknown";
}

export function environmentKey(name: string): string | undefined {
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    return env?.[name];
  } catch {
    // Deno without --allow-env throws on reading the environment.
    return undefined;
  }
}

function inBrowser(): boolean {
  const scope = globalThis as { window?: unknown; document?: unknown };
  return typeof scope.window !== "undefined" && typeof scope.document !== "undefined";
}

export function refuseBrowser(name: string): void {
  if (inBrowser()) {
    throw new BrokersocketError(
      `${name} can't run in a browser: the API doesn't answer browsers' cross-origin requests, and an API key in a web page would leak. Call the API from your server.`,
    );
  }
}

/** A new idempotency key (a UUID). Make one, save it, then pass it as `idempotencyKey`. */
export function newKey(): string {
  return crypto.randomUUID();
}

// 1 to 128 visible ASCII characters, not starting with `hk:` (Brokersocket's own keys). Spaces are
// allowed inside a key but not at its ends, where HTTP would strip them and change the key.
const TRADE_KEY_PATTERN = /^[\x21-\x7e](?:[\x20-\x7e]{0,126}[\x21-\x7e])?$/;

export function checkTradeKey(key: string | undefined): string {
  if (key === undefined) return newKey();
  if (typeof key !== "string" || !TRADE_KEY_PATTERN.test(key)) {
    throw new TypeError("idempotencyKey must be 1 to 128 visible ASCII characters, with no space at either end");
  }
  if (key.startsWith("hk:")) {
    throw new TypeError("idempotencyKey must not start with hk:, which Brokersocket's own requests use");
  }
  return key;
}

// 1 to 255 printable ASCII characters. Spaces are allowed inside a key but not at its ends, where
// HTTP would strip them and change the key.
const PARTNER_KEY_PATTERN = /^[\x21-\x7e](?:[\x20-\x7e]{0,253}[\x21-\x7e])?$/;

export function checkPartnerKey(key: string | undefined): string {
  if (key === undefined) return newKey();
  if (typeof key !== "string" || !PARTNER_KEY_PATTERN.test(key)) {
    throw new TypeError("idempotencyKey must be 1 to 255 printable ASCII characters, with no space at either end");
  }
  return key;
}

/**
 * The caller's cancellation reason, unchanged. When it is an ordinary object that can take a new
 * property, the key is set on it too, as a convenience: a string or frozen reason can't carry it, so
 * the dependable way is to make the key with newKey() before sending.
 */
function withKey(reason: unknown, key: string): unknown {
  if (typeof reason === "object" && reason !== null && Object.isExtensible(reason) && !("idempotencyKey" in reason)) {
    try {
      Object.defineProperty(reason, "idempotencyKey", { value: key, enumerable: true, configurable: true });
    } catch {
      // A proxy or exotic object refused it: the reason still passes through unchanged.
    }
  }
  return reason;
}

/** Each operation's documented error codes, from the API document. */
const DOCUMENTED_CODES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  OPERATIONS.map((op) => [op.operationId, new Set<string>(op.codes)]),
);

/** The codes a trade call reads by its operation's policy: those documented, less `readAsUnknown`. */
function documentedFor(spec: CallSpec): ReadonlySet<string> | undefined {
  const documented = spec.operation && DOCUMENTED_CODES.get(spec.operation);
  const unknown = spec.readAsUnknown;
  if (!documented || !unknown) return documented;
  return new Set([...documented].filter((code) => !unknown.includes(code)));
}

/** How the sender reaches the API and how it reads and retries a call. */
export interface SenderConfig {
  apiKey: string;
  baseUrl: string;
  userAgent: string;
  transport: { fetch: FetchLike; runtimeFetch: boolean };
  /** How long one attempt may take before any call's `timeoutMs` overrides it. */
  timeoutMs: number;
  /** Retries after the first attempt before any call's `maxRetries` overrides it. */
  maxRetries: number;
  retryDeadlineMs: number;
  clock: Clock;
  random: () => number;
  /** The idempotency key a keyed call sends: the caller's, or a new one. */
  keyFor: (key: string | undefined) => string;
  /** OutcomeUnknown's message, when the keyed call is not a trade. */
  unknownMessage?: (cause: BrokersocketError) => string;
}

/** Sends calls to one API base URL with the shared retry rules. */
export class Sender {
  readonly #config: SenderConfig;

  constructor(config: SenderConfig) {
    this.#config = config;
  }

  /** Sends one call, with retries. */
  async send(spec: CallSpec, options: TradeCallOptions = {}): Promise<unknown> {
    const config = this.#config;
    const trade = spec.call === "trade";
    // One key per call: every attempt sends the same one. Checked before anything is sent.
    const key = trade ? config.keyFor(options.idempotencyKey) : undefined;
    const { service, successBytes = false } = spec;
    const headers: Record<string, string> = {
      "User-Agent": config.userAgent,
      Accept: successBytes ? "application/octet-stream, application/json" : "application/json",
    };
    // The API key goes to the API only.
    const credential = service ? service.grant : config.apiKey;
    if (credential !== null) headers.Authorization = `Bearer ${credential}`;
    if (key !== undefined) headers["Idempotency-Key"] = key;
    const request: HttpRequest = {
      method: spec.method,
      url: service ? spec.path : `${config.baseUrl}${spec.path}`,
      headers,
      successBytes,
      secretUrl: service?.grant === null,
    };
    if (service?.body !== undefined) {
      if (service.body instanceof Uint8Array) headers["Content-Type"] = "application/octet-stream";
      request.body = service.body;
    } else if (spec.body !== undefined) {
      headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(spec.body);
    }
    const documented = documentedFor(spec);
    const maxRetries = options.maxRetries ?? config.maxRetries;
    const timeoutMs = options.timeoutMs ?? config.timeoutMs;
    const { signal } = options;
    const clock = config.clock;
    const deadline = clock.now() + config.retryDeadlineMs;
    const retriesFor = new Map<string, number>();
    let retries = 0;
    // Once any attempt may have reached the host, the call can only return a recorded request or
    // raise OutcomeUnknown: a later refusal says nothing about that attempt.
    let maybeSent = false;
    const fail = (error: BrokersocketError): BrokersocketError => {
      if (key === undefined) return error;
      if (maybeSent) {
        const fields: { idempotencyKey: string; cause: BrokersocketError; message?: string } = {
          idempotencyKey: key,
          cause: error,
        };
        if (config.unknownMessage) fields.message = config.unknownMessage(error);
        return new OutcomeUnknown(fields);
      }
      // Nothing was sent, but the key is handed back all the same, so a retry later can reuse it.
      error.idempotencyKey = key;
      return error;
    };
    const cancelled = (reason: unknown): unknown => (key === undefined ? reason : withKey(reason, key));

    for (;;) {
      if (signal?.aborted) throw cancelled(signal.reason);
      let result: AttemptResult;
      try {
        result = await attempt(config.transport, request, timeoutMs, signal);
      } catch (reason) {
        // attempt() throws only the caller's abort reason.
        throw cancelled(reason);
      }
      // A call cancelled while its attempt ran ends with the caller's reason, whatever came back.
      if (signal?.aborted) throw cancelled(signal.reason);
      const verdict = interpret(result, spec.call, key, documented, spec.successJson);
      if (verdict.kind === "request") return verdict.request;
      if (verdict.kind === "json") return verdict.value;
      if (verdict.kind === "bytes") return verdict.bytes;
      if (verdict.maybeSent) maybeSent = true;
      if (verdict.kind === "stop") throw fail(verdict.error);

      const used = retriesFor.get(verdict.reason) ?? 0;
      if (retries >= maxRetries || (verdict.limit !== undefined && used >= verdict.limit)) throw fail(verdict.error);
      const wait = verdict.retryAfterMs ?? backoffMs(retries + 1, config.random());
      // A wait that would end after the deadline isn't waited for.
      if (clock.now() + wait > deadline) throw fail(verdict.error);
      try {
        await clock.sleep(wait, signal);
      } catch (reason) {
        throw cancelled(reason);
      }
      if (signal?.aborted) throw cancelled(signal.reason);
      if (clock.now() > deadline) throw fail(verdict.error);
      retries += 1;
      retriesFor.set(verdict.reason, used + 1);
    }
  }
}
