// Price streams over real sockets on this machine: the runtime's own WebSocket against a local
// server that answers like the gateway, refusals and close codes included.

import { createServer, type IncomingMessage, type Server, STATUS_CODES } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { type WebSocket as ServerSocket, WebSocketServer } from "ws";
import {
  APIConnectionError,
  APIError,
  AuthenticationError,
  Brokersocket,
  InvalidRequest,
  NotFound,
  type PriceEvent,
  type PriceStream,
  type PriceStreamOptions,
  RateLimited,
  Unavailable,
  type WebSocketLike,
} from "../src/index.js";
import { ACCOUNT_ID, API_KEY, FakeClock } from "./support/fakes.js";

const STREAM_PATH = `/v1/accounts/${ACCOUNT_ID}/prices/stream`;

interface Answer {
  status: number;
  /** Sent as JSON; left out, the answer has no body. */
  body?: unknown;
  headers?: Record<string, string>;
}

function answerText(answer: Answer): string {
  return answer.body === undefined ? "" : JSON.stringify(answer.body);
}

/** One open stream, as the server sees it. */
class Connection {
  readonly messages: unknown[] = [];
  readonly closed: Promise<number>;
  #waiting: Array<(message: unknown) => void> = [];

  constructor(
    readonly socket: ServerSocket,
    readonly request: IncomingMessage,
  ) {
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      const waiting = this.#waiting.shift();
      if (waiting) waiting(message);
      else this.messages.push(message);
    });
    this.closed = new Promise((resolve) => socket.on("close", (code) => resolve(code)));
  }

  /** The symbols the URL asked for, decoded. */
  get asked(): string[] {
    const query = new URL(this.request.url ?? "", "http://localhost").search;
    if (query === "") return [];
    return query.slice("?symbols=".length).split(",").map(decodeURIComponent);
  }

  send(event: unknown): void {
    this.socket.send(typeof event === "string" ? event : JSON.stringify(event));
  }

  /** Sends `connected` for the symbols the URL asked for. */
  connected(): void {
    this.send({
      type: "connected",
      account: ACCOUNT_ID,
      connected: true,
      max_symbols: 50,
      subscribed: this.asked,
      pending: [],
      unknown: [],
    });
  }

  nextMessage(): Promise<unknown> {
    const message = this.messages.shift();
    if (message !== undefined) return Promise.resolve(message);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }
}

interface Gateway {
  baseUrl: string;
  upgrades: IncomingMessage[];
  probes: IncomingMessage[];
  /** Resolves with the nth connection the server accepted, counting from 0. */
  connection(index: number): Promise<Connection>;
}

let server: Server | undefined;
const serverSockets = new Set<ServerSocket>();
const streams: PriceStream[] = [];

// A test that fails part way leaves nothing running: with the fake clock, an open stream would
// reconnect without waiting.
afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  for (const socket of serverSockets) socket.terminate();
  serverSockets.clear();
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

/**
 * A local gateway. `upgrade` answers the nth upgrade request with a refusal, or accepts it (undefined).
 * A plain request answers `probe`, by default 426 as the gateway does once the key and account pass.
 */
async function gateway(
  upgrade: (index: number) => Answer | undefined = () => undefined,
  probe: Answer = { status: 426, body: { error: "upgrade_required", message: "Open this route as a WebSocket." } },
): Promise<Gateway> {
  const upgrades: IncomingMessage[] = [];
  const probes: IncomingMessage[] = [];
  const accepted: Array<(connection: Connection) => void> = [];
  const connections: Array<Promise<Connection>> = [];
  const slot = (index: number) => {
    while (connections.length <= index) {
      connections.push(new Promise((resolve) => accepted.push(resolve)));
    }
    return connections[index] as Promise<Connection>;
  };
  let acceptedCount = 0;
  const sockets = new WebSocketServer({ noServer: true });
  const created = createServer((request, response) => {
    probes.push(request);
    response.writeHead(probe.status, { "Content-Type": "application/json", ...probe.headers });
    response.end(answerText(probe));
  });
  created.on("upgrade", (request, socket, head) => {
    const refusal = upgrade(upgrades.length);
    upgrades.push(request);
    if (refusal) {
      const body = answerText(refusal);
      const headers = Object.entries({ "Content-Type": "application/json", ...refusal.headers })
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("");
      socket.end(
        `HTTP/1.1 ${refusal.status} ${STATUS_CODES[refusal.status]}\r\n${headers}Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      serverSockets.add(ws);
      slot(acceptedCount);
      accepted[acceptedCount]?.(new Connection(ws, request));
      acceptedCount += 1;
    });
  });
  server = created;
  await new Promise<void>((resolve) => created.listen(0, "127.0.0.1", resolve));
  const { port } = created.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, upgrades, probes, connection: slot };
}

function client(baseUrl: string, clock = new FakeClock()) {
  return new Brokersocket({ apiKey: API_KEY, baseUrl, clock, random: () => 0 });
}

/** A stream on `baseUrl`, closed after the test. */
function open(baseUrl: string, symbols?: string[], options?: PriceStreamOptions, clock?: FakeClock): PriceStream {
  const stream = client(baseUrl, clock).account(ACCOUNT_ID).prices.stream(symbols, options);
  streams.push(stream);
  return stream;
}

async function nextEvent(stream: PriceStream): Promise<PriceEvent> {
  const result = await stream.next();
  if (result.done) throw new Error("The stream ended");
  return result.value;
}

const TICK = {
  type: "tick",
  symbol: "EURUSD",
  bid: 1.08512,
  ask: 1.08524,
  last: 0,
  volume: 0,
  flags: 6,
  time_msc: 1794067825114,
};

test("yields each event the server sends, and sends each change as a message", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD", "US30+", "EUR/USD", "#AAPL", "EURUSD"]);
  const server = await api.connection(0);

  // Each name encoded on its own, joined by raw commas, once each; the key only in the header.
  expect(server.request.url).toBe(`${STREAM_PATH}?symbols=EURUSD,US30%2B,EUR%2FUSD,%23AAPL`);
  expect(server.request.headers.authorization).toBe(`Bearer ${API_KEY}`);
  expect(server.request.headers["user-agent"]).toMatch(/^brokersocket-node\//);

  server.connected();
  server.send(TICK);
  server.send({ type: "status", connected: false, reason: "disconnected" });
  server.send({ type: "later", note: "a type this version doesn't know" });
  server.socket.send(Buffer.from([1, 2, 3]));
  server.send({ type: "error", code: "rate_limited", message: "One change a second." });
  expect(await nextEvent(stream)).toMatchObject({
    type: "connected",
    subscribed: ["EURUSD", "US30+", "EUR/USD", "#AAPL"],
  });
  expect(await nextEvent(stream)).toEqual(TICK);
  expect(await nextEvent(stream)).toEqual({ type: "status", connected: false, reason: "disconnected" });
  expect(await nextEvent(stream)).toEqual({ type: "error", code: "rate_limited", message: "One change a second." });

  stream.subscribe(["GBPUSD", "GBPUSD"]);
  expect(await server.nextMessage()).toEqual({ type: "subscribe", symbols: ["GBPUSD"] });
  server.send({ type: "subscribed", symbols: ["EURUSD", "GBPUSD"], pending: [], unknown: ["FAKE"] });
  expect(await nextEvent(stream)).toEqual({
    type: "subscribed",
    symbols: ["EURUSD", "GBPUSD"],
    pending: [],
    unknown: ["FAKE"],
  });
  stream.unsubscribe(["EURUSD"]);
  expect(await server.nextMessage()).toEqual({ type: "unsubscribe", symbols: ["EURUSD"] });
  expect(stream.symbols).toEqual(["US30+", "EUR/USD", "#AAPL", "GBPUSD"]);
  stream.set([]);
  expect(await server.nextMessage()).toEqual({ type: "set", symbols: [] });
  expect(stream.symbols).toEqual([]);

  stream.close();
  expect(await server.closed).toBe(1000);
  expect(await stream.next()).toEqual({ value: undefined, done: true });
});

test("4010 reconnects at once and 1001 after a wait, each asking for the symbols as they were changed", async () => {
  const clock = new FakeClock();
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"], {}, clock);

  const first = await api.connection(0);
  first.connected();
  await nextEvent(stream);
  stream.subscribe(["GBPUSD"]);
  await first.nextMessage();
  first.socket.close(4010, "account moved, reconnect");

  const second = await api.connection(1);
  expect(second.asked).toEqual(["EURUSD", "GBPUSD"]);
  expect(clock.sleeps).toEqual([]);
  second.connected();
  await nextEvent(stream);
  stream.unsubscribe(["EURUSD"]);
  await second.nextMessage();
  second.socket.close(1001, "going away");

  const third = await api.connection(2);
  expect(third.asked).toEqual(["GBPUSD"]);
  // The first wait: 0.5 s with full jitter (random 0 halves it).
  expect(clock.sleeps).toEqual([250]);
  third.connected();
  expect(await nextEvent(stream)).toMatchObject({ type: "connected", subscribed: ["GBPUSD"] });
  stream.close();
});

test("a connection dropped without a close message (1006) is reconnected after a wait", async () => {
  const clock = new FakeClock();
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"], {}, clock);
  const first = await api.connection(0);
  first.connected();
  await nextEvent(stream);
  first.socket.terminate();
  const second = await api.connection(1);
  expect(second.asked).toEqual(["EURUSD"]);
  expect(clock.sleeps).toEqual([250]);
});

test("a change made before the server's connected event goes out with set once it comes", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"]);
  const server = await api.connection(0);
  stream.subscribe(["XAUUSD"]);
  server.connected();
  expect(await server.nextMessage()).toEqual({ type: "set", symbols: ["EURUSD", "XAUUSD"] });
  stream.close();
});

test("symbols too long for the query are left out of the URL and sent with set", async () => {
  const api = await gateway();
  const long = Array.from({ length: 50 }, (_, index) => `${"S".repeat(58)}${index}`.slice(0, 60));
  const stream = open(api.baseUrl, long);
  const server = await api.connection(0);
  expect(server.request.url).toBe(STREAM_PATH);
  server.connected();
  expect(await server.nextMessage()).toEqual({ type: "set", symbols: long });
  stream.close();
});

test("names are encoded to RFC 3986's unreserved characters, as the gateway encodes them again for the host", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["US30!", "O'BRIEN", "(DE40)*", "A-B.C_D~E"]);
  const server = await api.connection(0);
  expect(server.request.url).toBe(`${STREAM_PATH}?symbols=US30%21,O%27BRIEN,%28DE40%29%2A,A-B.C_D~E`);
  expect(server.asked).toEqual(["US30!", "O'BRIEN", "(DE40)*", "A-B.C_D~E"]);
  stream.close();
});

test("a set that passes 2,048 bytes only once !'()* are encoded is sent with set, after connected", async () => {
  const api = await gateway();
  // 50 names of 20 bytes: 1,057 bytes with encodeURIComponent, about 2,800 with each ! as %21.
  const punctuated = Array.from({ length: 50 }, (_, index) => `S${index}`.padEnd(20, "!"));
  const stream = open(api.baseUrl, punctuated);
  const server = await api.connection(0);
  expect(server.request.url).toBe(STREAM_PATH);
  expect(server.messages).toEqual([]);
  server.connected();
  expect(await server.nextMessage()).toEqual({ type: "set", symbols: punctuated });
  stream.close();
});

test("with no symbols the URL has no query, and set([]) after a reconnect leaves it out again", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl);
  const first = await api.connection(0);
  expect(first.request.url).toBe(STREAM_PATH);
  first.connected();
  await nextEvent(stream);
  first.socket.close(1012, "engine unavailable, reconnect");
  const second = await api.connection(1);
  expect(second.request.url).toBe(STREAM_PATH);
  stream.close();
});

test.each([
  [4001, AuthenticationError],
  [4004, NotFound],
  [1009, InvalidRequest],
])("a close with %d ends the stream with that error, and no reconnect", async (code, ErrorClass) => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"]);
  const server = await api.connection(0);
  server.connected();
  server.send(TICK);
  server.socket.close(code, "closed");
  expect(await nextEvent(stream)).toMatchObject({ type: "connected" });
  // Events that came before the close are read first.
  expect(await nextEvent(stream)).toEqual(TICK);
  const error = await stream.next().catch((e) => e);
  expect(error).toBeInstanceOf(ErrorClass);
  // The status is the close code itself, as in the Python SDK.
  expect(error).toMatchObject({
    status: code,
    code: null,
    raw: "closed",
    message: expect.stringContaining(String(code)),
  });
  expect(await stream.next()).toEqual({ value: undefined, done: true });
  expect(api.upgrades).toHaveLength(1);
});

test("a clean 1000 from the server ends the iteration", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"]);
  const server = await api.connection(0);
  server.connected();
  server.send(TICK);
  server.socket.close(1000);
  const seen: string[] = [];
  for await (const event of stream) seen.push(event.type);
  expect(seen).toEqual(["connected", "tick"]);
  expect(api.upgrades).toHaveLength(1);
});

test.each([
  [401, { error: "invalid_api_key", message: "The key isn't valid." }, {}, AuthenticationError],
  [404, { error: "no_such_account", message: "No such account." }, {}, NotFound],
  [429, { error: "rate_limited", message: "Too many requests." }, { "Retry-After": "3" }, RateLimited],
])(
  "an upgrade refused %d ends the stream with that error, read from a plain request",
  async (status, body, headers, ErrorClass) => {
    const answer = { status, body, headers };
    const api = await gateway(() => answer, answer);
    const stream = open(api.baseUrl, ["EURUSD"]);
    const error = await stream.next().catch((e) => e);
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toMatchObject({ status, code: body.error });
    if (error instanceof RateLimited) expect(error.retryAfter).toBe(3);
    expect(api.probes).toHaveLength(1);
    expect(api.probes[0]?.url).toBe(`${STREAM_PATH}?symbols=EURUSD`);
    expect(api.probes[0]?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    // No reconnect: the runtime's WebSocket may send one upgrade again itself on a 401.
    expect(new Set(api.upgrades.map((request) => request.url))).toEqual(new Set([`${STREAM_PATH}?symbols=EURUSD`]));
    expect(api.upgrades.length).toBeLessThanOrEqual(2);
  },
);

test.each([
  [429, { error: "too_many_streams", message: "Too many streams." }, 5, RateLimited],
  [400, { error: "too_many_symbols", message: "The account has no symbols left." }, null, InvalidRequest],
  [401, undefined, null, AuthenticationError],
  [404, undefined, null, NotFound],
  [429, undefined, null, RateLimited],
])(
  "a plain request answering %d is that status's error whatever its code or body",
  async (status, body, retryAfter, ErrorClass) => {
    const headers: Record<string, string> = retryAfter === null ? {} : { "Retry-After": String(retryAfter) };
    const answer = { status, body, headers };
    const api = await gateway(() => answer, answer);
    const stream = open(api.baseUrl, ["EURUSD"]);
    const error = await stream.next().catch((e) => e);
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toMatchObject({
      status,
      code: body?.error ?? null,
      body,
      raw: body === undefined ? "" : JSON.stringify(body),
    });
    if (error instanceof RateLimited) expect(error.retryAfter).toBe(retryAfter);
    expect(api.probes).toHaveLength(1);
  },
);

test("a 503 before the stream opens is retried after a wait", async () => {
  const clock = new FakeClock();
  const unavailable = { status: 503, body: { error: "engine_unavailable", message: "The host can't be reached." } };
  const api = await gateway((index) => (index === 0 ? unavailable : undefined), unavailable);
  const stream = open(api.baseUrl, ["EURUSD"], {}, clock);
  const server = await api.connection(0);
  server.connected();
  expect(await nextEvent(stream)).toMatchObject({ type: "connected" });
  expect(clock.sleeps).toEqual([250]);
  stream.close();
});

test("refusals a plain request can't explain (426) end the stream after 10 in a row", async () => {
  const clock = new FakeClock();
  const tooMany = { status: 400, body: { error: "too_many_symbols", message: "The account has no symbols left." } };
  const api = await gateway(() => tooMany);
  const stream = open(api.baseUrl, ["EURUSD"], {}, clock);
  const error = await stream.next().catch((e) => e);
  expect(error).toBeInstanceOf(APIError);
  expect(error).toMatchObject({ status: 426, code: "upgrade_required" });
  expect(error.message).toMatch(/refused before it opened/);
  expect(api.upgrades).toHaveLength(10);
  // 0.5 s doubling to 30 s, halved by random 0.
  expect(clock.sleeps).toEqual([250, 500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
});

test("with reconnect false, a drop or a 503 ends the stream with its error", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"], { reconnect: false });
  const server = await api.connection(0);
  server.connected();
  await nextEvent(stream);
  server.socket.close(1001, "going away");
  const error = await stream.next().catch((e) => e);
  expect(error).toBeInstanceOf(APIConnectionError);
  expect(error.message).toMatch(/1001/);
  expect(api.upgrades).toHaveLength(1);

  const unavailable = { status: 503, body: { error: "engine_unavailable", message: "The host can't be reached." } };
  const refusing = await gateway(() => unavailable, unavailable);
  const refused = open(refusing.baseUrl, ["EURUSD"], { reconnect: false });
  expect(await refused.next().catch((e) => e)).toBeInstanceOf(Unavailable);
  expect(refusing.upgrades).toHaveLength(1);
});

test("aborting the signal closes the stream with 1000 and throws the reason", async () => {
  const api = await gateway();
  const controller = new AbortController();
  const stream = open(api.baseUrl, ["EURUSD"], { signal: controller.signal });
  const server = await api.connection(0);
  server.connected();
  await nextEvent(stream);
  const waiting = stream.next();
  const reason = new Error("stopped");
  controller.abort(reason);
  await expect(waiting).rejects.toBe(reason);
  expect(await server.closed).toBe(1000);
});

test("breaking out of a for await loop closes the stream with 1000", async () => {
  const api = await gateway();
  const stream = open(api.baseUrl, ["EURUSD"]);
  const server = await api.connection(0);
  server.connected();
  server.send(TICK);
  for await (const event of stream) {
    if (event.type === "tick") break;
  }
  expect(await server.closed).toBe(1000);
  expect(api.upgrades).toHaveLength(1);
});

/**
 * A stream whose socket of its own is refused with `errorEvent` before it opens, and the URLs any
 * plain request asked.
 */
function refusedByOwnSocket(errorEvent: object): { stream: PriceStream; fetched: string[] } {
  const fetched: string[] = [];
  const webSocket = (): WebSocketLike => {
    const listeners = new Map<string, (event: object) => void>();
    // Error, then close, as the runtime's WebSocket fires them after a refused upgrade.
    setTimeout(() => {
      listeners.get("error")?.(errorEvent);
      listeners.get("close")?.({ code: 1006, reason: "" });
    }, 0);
    return {
      readyState: 3,
      send() {},
      close() {},
      addEventListener(type: string, listener: (event: never) => void) {
        listeners.set(type, listener as (event: object) => void);
      },
    };
  };
  const stream = new Brokersocket({
    apiKey: API_KEY,
    baseUrl: "http://127.0.0.1:9",
    fetch: async (url) => {
      fetched.push(url);
      return new Response("{}");
    },
  })
    .account(ACCOUNT_ID)
    .prices.stream(["EURUSD"], { webSocket });
  streams.push(stream);
  return { stream, fetched };
}

test.each([
  [401, { error: "invalid_api_key", message: "The key isn't valid." }, undefined, AuthenticationError],
  [429, { error: "too_many_streams", message: "Too many streams." }, new Headers({ "Retry-After": "7" }), RateLimited],
  [400, { error: "too_many_symbols", message: "The account has no symbols left." }, undefined, InvalidRequest],
  [404, undefined, undefined, NotFound],
])(
  "a socket that says it was refused %d is read without a plain request",
  async (status, body, headers, ErrorClass) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const { stream, fetched } = refusedByOwnSocket({ status, body: raw, headers });
    const error = await stream.next().catch((e) => e);
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toMatchObject({ status, code: body?.error ?? null, body, raw });
    if (error instanceof RateLimited) expect(error.retryAfter).toBe(7);
    expect(fetched).toEqual([]);
  },
);

test.each([
  ["the event", (error: APIError) => error],
  ["the event's error", (error: APIError) => ({ error })],
])("a socket's own APIError as %s ends the stream as it is, without a plain request", async (_, eventFor) => {
  const own = new APIError({ status: 403, code: "forbidden_here", body: undefined, raw: "", message: "Not here." });
  const { stream, fetched } = refusedByOwnSocket(eventFor(own));
  expect(await stream.next().catch((e) => e)).toBe(own);
  expect(fetched).toEqual([]);
});

test.each([
  ["an empty name", [""]],
  ["a comma", ["EUR,USD"]],
  ["a control character", ["EUR\u0001USD"]],
  ["a space at an end", ["EURUSD "]],
  ["65 bytes", ["A".repeat(65)]],
  ["33 two-byte characters", ["é".repeat(33)]],
  ["51 symbols", Array.from({ length: 51 }, (_, index) => `S${index}`)],
])("a list with %s is refused InvalidRequest before anything opens", (_, symbols) => {
  const opened: string[] = [];
  const webSocket = (url: string) => {
    opened.push(url);
    throw new Error("not opened");
  };
  const account = new Brokersocket({ apiKey: API_KEY, webSocket }).account(ACCOUNT_ID);
  expect(() => account.prices.stream(symbols)).toThrow(InvalidRequest);
  expect(opened).toEqual([]);
});

test("64 bytes is a valid name, and changes past 50 symbols in all are refused with nothing sent", async () => {
  const api = await gateway();
  const fifty = Array.from({ length: 49 }, (_, index) => `S${index}`).concat(["é".repeat(32)]);
  const stream = open(api.baseUrl, fifty);
  const server = await api.connection(0);
  server.connected();
  await nextEvent(stream);
  expect(() => stream.subscribe(["ONE_MORE"])).toThrow(InvalidRequest);
  expect(() => stream.set(["EUR,USD"])).toThrow(InvalidRequest);
  expect(stream.symbols).toEqual(fifty);
  stream.subscribe(["S0"]);
  // The first message the server gets is the valid one.
  expect(await server.nextMessage()).toEqual({ type: "subscribe", symbols: ["S0"] });
  stream.close();
});
