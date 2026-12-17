// An account's live prices over a WebSocket: the events it sends, the symbols it watches, and
// reconnecting when it drops.

import { type AttemptResult, attempt, type FetchLike } from "./attempt.js";
import type { Clock } from "./client.js";
import { backoffMs, interpret, retryAfterMs } from "./core.js";
import {
  APIConnectionError,
  APIError,
  AuthenticationError,
  BrokersocketError,
  InvalidRequest,
  isRecord,
  NotFound,
  RateLimited,
} from "./errors.js";
import type { ErrorClass } from "./policy.js";

/** The first event on every connection, the reconnects' included. */
export interface ConnectedEvent {
  type: "connected";
  account: string;
  /** Whether the account is connected to the broker now. */
  connected: boolean;
  /** How many symbols this stream may watch. */
  max_symbols: number;
  /** Symbols the broker knows that the stream is watching. */
  subscribed: string[];
  /** Symbols the broker hasn't confirmed yet: a `subscribed` event follows once it has. */
  pending: string[];
  /** Names the broker doesn't have. They aren't watched. */
  unknown: string[];
}

/**
 * The answer to `subscribe`, `unsubscribe` and `set`, with the stream's whole set after the change.
 * Also sent unasked when pending symbols are confirmed, or the account reconnects to its broker.
 */
export interface SubscribedEvent {
  type: "subscribed";
  symbols: string[];
  pending: string[];
  unknown: string[];
}

/** A symbol's new price: the tick call's fields. At most one every 50 ms for each symbol. */
export interface TickEvent {
  type: "tick";
  symbol: string;
  bid: number;
  ask: number;
  last: number;
  volume: number;
  flags: number;
  /** The tick's time in milliseconds since 1970, by the broker's server clock. */
  time_msc: number;
}

/** The account's connection to the broker changed. Ticks stop while it is away. */
export interface StatusEvent {
  type: "status";
  connected: boolean;
  /** The account's `status`, such as `disconnected` or `auth_failed`. Left out when connected. */
  reason?: string;
}

/** A change was refused, and nothing changed. The stream stays open. */
export interface ErrorEvent {
  type: "error";
  /** Check `code`, not `message`: the wording may change. */
  code: "invalid_message" | "too_many_symbols" | "rate_limited" | (string & {});
  message: string;
}

/** Every event a price stream yields. `type` tells them apart. */
export type PriceEvent = ConnectedEvent | SubscribedEvent | TickEvent | StatusEvent | ErrorEvent;

const EVENT_TYPES: ReadonlySet<string> = new Set(["connected", "subscribed", "tick", "status", "error"]);

/**
 * The part of a WebSocket a price stream uses: the standard one, which Node's built-in WebSocket and
 * the `ws` package's both have.
 *
 * When the stream is refused before it opens, the runtime's own WebSocket doesn't say why, so the
 * stream asks the same URL again with a plain request to find out. A socket of your own can say
 * instead: give its `error` event a `status` (the refusal's HTTP status), and optionally `body` (its
 * text) and `headers` (a `Headers`), and the stream reads those. Or make the event, or its `error`,
 * an `APIError`, and the stream ends with that error as it is (or retries it, from 500 up).
 */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number; reason: string }) => void): void;
  addEventListener(type: "open" | "error", listener: (event: object) => void): void;
}

/**
 * Opens a WebSocket to `url`, sending `init.headers` (the API key, in `Authorization`) on the upgrade
 * request. With the `ws` package: `(url, init) => new WebSocket(url, init)`. It must not follow
 * redirects, which would send the key on.
 */
export type WebSocketFactory = (url: string, init: { headers: Record<string, string> }) => WebSocketLike;

/** Options for `prices.stream`. */
export interface PriceStreamOptions {
  /**
   * Reconnect when the stream drops or can't open for now (a release, a network fault, the account's
   * host restarting). Defaults to true. With false, the first such failure ends the stream with its
   * error.
   */
  reconnect?: boolean;
  /** Aborting it closes the stream: iterating throws the signal's reason, as it is. */
  signal?: AbortSignal;
  /** Opens the WebSocket. Defaults to the client's `webSocket` option, then the runtime's own. */
  webSocket?: WebSocketFactory;
}

/** What a stream needs from the client. */
export interface StreamContext {
  /** The stream's URL, http or https, without a query. */
  url: string;
  /** The key and the User-Agent, sent on the upgrade and on the plain request after a refusal. */
  headers: Record<string, string>;
  transport: { fetch: FetchLike; runtimeFetch: boolean };
  webSocket: WebSocketFactory | undefined;
  clock: Clock;
  random: () => number;
  timeoutMs: number;
}

const MAX_SYMBOLS = 50;
const MAX_SYMBOL_BYTES = 64;
const MAX_QUERY_BYTES = 2048;
/** Reconnect waits start at 0.5 s and double up to this, with jitter. */
const MAX_BACKOFF_MS = 30_000;
/** A connection that stayed open this long starts the waits over. */
const STABLE_MS = 30_000;
/**
 * Refusals in a row that a plain request can't explain (it answers 426: the key and account are
 * fine) before the stream gives up. With the waits, about one to two minutes.
 */
const MAX_UNEXPLAINED_REFUSALS = 10;
const OPEN = 1;
const NORMAL_CLOSURE = 1000;

/** How one connection ended. */
type Ending =
  | { opened: true; code: number; reason: string; upMs: number }
  /**
   * Refused or failed before it opened. `refusal`: the HTTP answer, or the socket's own `APIError`,
   * when the socket said what it was.
   */
  | { opened: false; refusal: AttemptResult | APIError | undefined };

/** What to do after a connection ended. */
type Next =
  | { kind: "end" }
  | { kind: "fail"; error: unknown }
  /** `now`: reconnect at once. `unexplained`: a refusal no plain request could explain. */
  | { kind: "retry"; error: BrokersocketError; now?: boolean; unexplained?: boolean };

type Waiter = {
  resolve: (result: IteratorResult<PriceEvent, undefined>) => void;
  reject: (error: unknown) => void;
};

const DONE: IteratorResult<PriceEvent, undefined> = { value: undefined, done: true };

/**
 * An account's live prices: iterate it with `for await` for its events. Get one with
 * `account.prices.stream(symbols)`.
 *
 * It opens at once and keeps the set of symbols you ask for: `subscribe`, `unsubscribe` and `set`
 * change it, and a reconnect asks for the same set. Events wait in memory until you read them, so
 * read them as they come. Breaking out of the loop closes the stream.
 */
export class PriceStream implements AsyncIterableIterator<PriceEvent, undefined> {
  readonly #context: StreamContext;
  readonly #reconnect: boolean;
  readonly #webSocket: WebSocketFactory;
  /** Aborted when the stream ends: stops the waits, the plain requests and the reconnects. */
  readonly #stop = new AbortController();
  /** The symbols you asked for, in the order asked: what a reconnect asks for. */
  #desired: string[];
  #socket: WebSocketLike | undefined;
  /** True once the current connection has sent `connected`: changes go out as messages from then on. */
  #live = false;
  readonly #events: PriceEvent[] = [];
  readonly #waiters: Waiter[] = [];
  #finished = false;
  /** Thrown once the events already queued are read. */
  #failure: { error: unknown } | undefined;

  /** Use `account.prices.stream(symbols)` rather than this. */
  constructor(context: StreamContext, symbols: readonly string[], options: PriceStreamOptions) {
    if (!/^https?:\/\//i.test(context.url)) {
      throw new BrokersocketError("A price stream needs an http or https baseUrl.");
    }
    this.#desired = checkSymbols(symbols);
    this.#context = context;
    this.#reconnect = options.reconnect ?? true;
    this.#webSocket = options.webSocket ?? context.webSocket ?? runtimeWebSocket();
    const { signal } = options;
    if (signal?.aborted) {
      this.#end({ error: signal.reason });
      return;
    }
    if (signal) {
      const onAbort = () => this.#abandon({ error: signal.reason });
      signal.addEventListener("abort", onAbort, { once: true });
      this.#stop.signal.addEventListener("abort", () => signal.removeEventListener("abort", onAbort), { once: true });
    }
    void this.#run();
  }

  /** The symbols the stream asks for, in the order asked. */
  get symbols(): readonly string[] {
    return [...this.#desired];
  }

  /**
   * Adds symbols. One already watched is fine. Throws InvalidRequest, with nothing sent, for a bad
   * name or a set that would pass 50 symbols. The server answers with a `subscribed` event, or an
   * `error` one if it refuses.
   */
  subscribe(symbols: readonly string[]): void {
    const names = checkSymbols(symbols);
    const next = [...new Set([...this.#desired, ...names])];
    if (next.length > MAX_SYMBOLS) throw invalid(`A stream watches at most ${MAX_SYMBOLS} symbols.`);
    this.#change("subscribe", names, next);
  }

  /** Stops watching symbols. One not watched is fine. */
  unsubscribe(symbols: readonly string[]): void {
    const names = checkSymbols(symbols);
    this.#change(
      "unsubscribe",
      names,
      this.#desired.filter((symbol) => !names.includes(symbol)),
    );
  }

  /** Replaces the whole set. `[]` stops watching everything, and the stream stays open. */
  set(symbols: readonly string[]): void {
    const names = checkSymbols(symbols);
    this.#change("set", names, names);
  }

  /** Closes the stream: iteration ends, and events not yet read are dropped. */
  close(): void {
    this.#abandon(undefined);
  }

  next(): Promise<IteratorResult<PriceEvent, undefined>> {
    const event = this.#events.shift();
    if (event) return Promise.resolve({ value: event, done: false });
    if (this.#failure) {
      const { error } = this.#failure;
      this.#failure = undefined;
      return Promise.reject(error);
    }
    if (this.#finished) return Promise.resolve(DONE);
    return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  /** Called when a `for await` loop ends early: closes the stream. */
  return(): Promise<IteratorResult<PriceEvent, undefined>> {
    this.close();
    return Promise.resolve(DONE);
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  #change(type: "subscribe" | "unsubscribe" | "set", names: string[], next: string[]): void {
    this.#desired = next;
    // Before `connected`, the connection's own check sends the whole set (see #onMessage).
    if (this.#live) this.#send({ type, symbols: names });
  }

  #send(message: { type: string; symbols: string[] }): void {
    const socket = this.#socket;
    if (socket?.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // The connection is closing: the reconnect asks for the whole set.
    }
  }

  #push(event: PriceEvent): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter.resolve({ value: event, done: false });
    else this.#events.push(event);
  }

  /** Ends the stream for the caller, dropping what wasn't read. */
  #abandon(failure: { error: unknown } | undefined): void {
    if (this.#finished) return;
    this.#events.length = 0;
    this.#end(failure);
  }

  /** Ends the stream: no more events. `failure` is thrown once the queued events are read. */
  #end(failure: { error: unknown } | undefined): void {
    if (this.#finished) return;
    this.#finished = true;
    this.#stop.abort();
    const socket = this.#socket;
    this.#socket = undefined;
    this.#live = false;
    try {
      socket?.close(NORMAL_CLOSURE);
    } catch {
      // Already closing.
    }
    let pending = failure;
    for (const waiter of this.#waiters.splice(0)) {
      if (pending) waiter.reject(pending.error);
      else waiter.resolve(DONE);
      pending = undefined;
    }
    this.#failure = pending;
  }

  async #run(): Promise<void> {
    // Connections in a row that failed or didn't stay up, for the wait before the next.
    let failures = 0;
    let unexplained = 0;
    try {
      while (!this.#finished) {
        const ending = await this.#connect();
        if (this.#finished) return;
        if (ending.opened && ending.upMs >= STABLE_MS) failures = 0;
        const next = ending.opened ? afterClose(ending) : await this.#afterRefusal(ending.refusal);
        if (this.#finished) return;
        if (next.kind === "end") return this.#end(undefined);
        if (next.kind === "fail") return this.#end({ error: next.error });
        if (!this.#reconnect) return this.#end({ error: next.error });
        unexplained = next.unexplained ? unexplained + 1 : 0;
        if (unexplained >= MAX_UNEXPLAINED_REFUSALS) return this.#end({ error: next.error });
        if (!next.now) {
          failures += 1;
          await this.#context.clock.sleep(
            backoffMs(failures, this.#context.random(), MAX_BACKOFF_MS),
            this.#stop.signal,
          );
        }
      }
    } catch (error) {
      // A wait or a plain request the stream's end cut short; or the socket factory threw.
      this.#end({ error });
    }
  }

  /** Opens one connection and resolves when it closes. */
  #connect(): Promise<Ending> {
    const query = queryFor(this.#desired);
    // The symbols this connection asks for: on `connected`, any others are sent with `set`.
    const asked = query === undefined ? [] : [...this.#desired];
    const url = this.#context.url.replace(/^http/i, "ws") + (query === undefined ? "" : `?${query}`);
    const socket = this.#webSocket(url, { headers: { ...this.#context.headers } });
    this.#socket = socket;
    this.#live = false;
    const { clock } = this.#context;
    return new Promise((resolve) => {
      let openedAt: number | undefined;
      let ended = false;
      const end = (ending: Ending) => {
        if (ended) return;
        ended = true;
        if (this.#socket === socket) {
          this.#socket = undefined;
          this.#live = false;
        }
        resolve(ending);
      };
      socket.addEventListener("open", () => {
        openedAt = clock.now();
      });
      socket.addEventListener("message", (event) => this.#onMessage(socket, event.data, asked));
      // Before it opens, an error ends the attempt: Node 22's WebSocket fires no close after a
      // refused upgrade.
      socket.addEventListener("error", (event) => {
        if (openedAt === undefined) end({ opened: false, refusal: refusalFrom(event) });
      });
      socket.addEventListener("close", (event) => {
        end(
          openedAt === undefined
            ? { opened: false, refusal: undefined }
            : { opened: true, code: event.code, reason: event.reason, upMs: clock.now() - openedAt },
        );
      });
    });
  }

  #onMessage(socket: WebSocketLike, data: unknown, asked: string[]): void {
    if (socket !== this.#socket || typeof data !== "string") return;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    // A type this version doesn't know is skipped.
    if (!isRecord(event) || typeof event.type !== "string" || !EVENT_TYPES.has(event.type)) return;
    if (event.type === "connected") {
      this.#live = true;
      if (!sameSymbols(asked, this.#desired)) this.#send({ type: "set", symbols: this.#desired });
    }
    this.#push(event as unknown as PriceEvent);
  }

  /**
   * Reads a refusal before the stream opened. The runtime's WebSocket gives no status, so unless the
   * socket said, the same URL is asked again with a plain request. The API checks the key, its rate
   * and the account before anything else, so that request answers the same 401, 404 or 429; past
   * those checks it answers 426 (not a WebSocket), which leaves the real refusal unknown.
   */
  async #afterRefusal(refusal: AttemptResult | APIError | undefined): Promise<Next> {
    if (refusal instanceof APIError) return afterRefused(refusal.status, refusal);
    const { url, headers, transport, timeoutMs } = this.#context;
    const query = queryFor(this.#desired);
    const result =
      refusal ??
      (await attempt(
        transport,
        {
          method: "GET",
          url: query === undefined ? url : `${url}?${query}`,
          headers: { ...headers, Accept: "application/json" },
        },
        timeoutMs,
        this.#stop.signal,
      ));
    if (result.kind === "no_connection" || result.kind === "lost") return { kind: "retry", error: result.error };
    if (result.kind === "unreadable") {
      const error = new APIConnectionError(`${result.status}: the answer's body could not be read to the end`, {
        status: result.status,
        raw: result.partial,
      });
      return { kind: "retry", error };
    }
    const { status } = result;
    const verdict = interpret(result, "read");
    // 426 means past the key and account checks: the real refusal is unknown. Nor does an answer
    // that isn't a refusal at all say anything.
    if (status === 426 || status < 400 || (verdict.kind !== "retry" && verdict.kind !== "stop")) {
      return { kind: "retry", error: unexplainedRefusal(result), unexplained: true };
    }
    return afterRefused(status, refusalByStatus(result) ?? verdict.error);
  }
}

/** A refusal before the stream opened: one from 500 up may mend, and any other won't. */
function afterRefused(status: number, error: BrokersocketError): Next {
  return status >= 500 ? { kind: "retry", error } : { kind: "fail", error };
}

/**
 * The stream's refusals that mean the same whatever their code or body: 400 (`invalid_request`,
 * `too_many_symbols`), 401, 404, and 429 (`rate_limited`, `too_many_streams`).
 */
const REFUSALS_BY_STATUS: Partial<Record<number, ErrorClass>> = {
  400: InvalidRequest,
  401: AuthenticationError,
  404: NotFound,
  429: RateLimited,
};

function refusalByStatus(result: Extract<AttemptResult, { kind: "answer" }>): APIError | undefined {
  const { status, headers, text } = result;
  const RefusalClass = REFUSALS_BY_STATUS[status];
  if (!RefusalClass) return undefined;
  const body = parseBody(text);
  const wait = retryAfterMs(headers);
  return new RefusalClass({
    status,
    code: errorCode(body),
    body,
    raw: text,
    retryAfter: wait === null ? null : wait / 1000,
  });
}

/** What a close after the stream opened means. An error's `status` is the close code. */
function afterClose({ code, reason }: { code: number; reason: string }): Next {
  const said = reason ? ` (${reason})` : "";
  const closed = { status: code, code: null, body: undefined, raw: reason };
  switch (code) {
    case NORMAL_CLOSURE:
      return { kind: "end" };
    case 4001:
      return {
        kind: "fail",
        error: new AuthenticationError({
          ...closed,
          message: `Closed 4001: the API key was rolled or revoked${said}`,
        }),
      };
    case 4004:
      return {
        kind: "fail",
        error: new NotFound({
          ...closed,
          message: `Closed 4004: the account was deleted or removed from the workspace${said}`,
        }),
      };
    case 1009:
      return {
        kind: "fail",
        error: new InvalidRequest({ ...closed, message: `Closed 1009: a message was over 8 KiB${said}` }),
      };
    case 4010:
      return {
        kind: "retry",
        error: new APIConnectionError(`Closed 4010: the account moved to another host${said}`),
        now: true,
      };
    default:
      return { kind: "retry", error: new APIConnectionError(`The price stream closed with ${code}${said}`) };
  }
}

function unexplainedRefusal(result: Extract<AttemptResult, { kind: "answer" }>): APIError {
  const body = parseBody(result.text);
  const code = errorCode(body);
  return new APIError({
    status: result.status,
    code,
    body,
    raw: result.text,
    message: `${result.status}${code ? ` ${code}` : ""}: the price stream was refused before it opened, after the key and account checks passed, and the WebSocket didn't say why. It may be the account's symbol limit (too_many_symbols), too many open streams (too_many_streams), or the account's host being unavailable.`,
  });
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorCode(body: unknown): string | null {
  return isRecord(body) && typeof body.error === "string" ? body.error : null;
}

/** The refusal a socket of your own put on its `error` event, if it did: an `APIError` or an HTTP answer. */
function refusalFrom(event: object): AttemptResult | APIError | undefined {
  if (event instanceof APIError) return event;
  const { status, body, headers, error } = event as {
    status?: unknown;
    body?: unknown;
    headers?: unknown;
    error?: unknown;
  };
  if (error instanceof APIError) return error;
  if (typeof status !== "number") return undefined;
  return {
    kind: "answer",
    status,
    headers: headers instanceof Headers ? headers : new Headers(),
    text: typeof body === "string" ? body : "",
  };
}

function runtimeWebSocket(): WebSocketFactory {
  const Native = (globalThis as { WebSocket?: new (url: string, init: unknown) => WebSocketLike }).WebSocket;
  if (typeof Native !== "function") {
    throw new BrokersocketError(
      "This runtime has no WebSocket: pass webSocket, such as (url, init) => new WebSocket(url, init) with the ws package.",
    );
  }
  return (url, init) => new Native(url, init);
}

/**
 * The `symbols=` query for these symbols: each name percent-encoded, joined by raw commas. Undefined
 * when there are none (an empty `symbols=` is refused) or the query would pass 2,048 bytes; then the
 * connection asks for them with `set` once it is open.
 */
function queryFor(symbols: readonly string[]): string | undefined {
  if (symbols.length === 0) return undefined;
  const query = `symbols=${symbols.map(encodeSymbol).join(",")}`;
  return query.length > MAX_QUERY_BYTES ? undefined : query;
}

/**
 * Every byte but RFC 3986's unreserved `A-Z a-z 0-9 - . _ ~` as `%XX`. The gateway encodes each name
 * this way again for the account's host, which also refuses a query past 2,048 bytes, so measuring
 * the same encoding keeps a set that fits here from being refused there. encodeURIComponent alone
 * leaves `!'()*` as they are.
 */
function encodeSymbol(symbol: string): string {
  return encodeURIComponent(symbol).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sameSymbols(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((symbol) => b.includes(symbol));
}

const encoder = new TextEncoder();

/**
 * The names, once each, in order. A name is 1 to 64 bytes of UTF-8, with no comma, no control
 * character and no space at either end; a list has at most 50 names.
 */
function checkSymbols(symbols: readonly string[]): string[] {
  if (!Array.isArray(symbols)) throw invalid("symbols must be an array of symbol names.");
  for (const symbol of symbols) {
    if (
      typeof symbol !== "string" ||
      symbol === "" ||
      /\p{Cs}/u.test(symbol) ||
      encoder.encode(symbol).length > MAX_SYMBOL_BYTES ||
      symbol.includes(",") ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it looks for.
      /[\x00-\x1f\x7f]/.test(symbol) ||
      symbol.trim() !== symbol
    ) {
      throw invalid(
        `${JSON.stringify(symbol)} isn't a symbol name: a name is 1 to 64 bytes, with no commas, control characters or spaces at either end.`,
      );
    }
  }
  const names = [...new Set(symbols)];
  if (names.length > MAX_SYMBOLS) throw invalid(`A stream watches at most ${MAX_SYMBOLS} symbols.`);
  return names;
}

/** A refusal before anything is sent, as the API would answer it. */
function invalid(message: string): InvalidRequest {
  return new InvalidRequest({ status: 400, code: "invalid_request", body: undefined, raw: "", message });
}
