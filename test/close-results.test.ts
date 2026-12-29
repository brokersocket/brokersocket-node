// What closes realized, close-all with cancel_pending, and MT5 trades that leave type_filling out,
// replayed from the API document's own examples through the real client.

import { describe, expect, expectTypeOf, test } from "vitest";
import {
  type Account,
  Brokersocket,
  type CloseAllOutcome,
  type FlattenAccountBody,
  type FlattenOutcome,
  InvalidRequest,
  type KillSwitchOutcome,
  NotFound,
  OutcomeUnknown,
  type RealisedOutcome,
  TerminalError,
  TerminalTimeout,
  type TradeRequest,
  toTradeRequest,
} from "../src/index.js";
import { ACCOUNT_ID, API_KEY, FakeClock, type Scripted, ScriptedFetch } from "./support/fakes.js";
import { documentExample } from "./support/mock-api.js";

/** The document's example `name` for `method path` (under the account) answering `status`, as a fresh copy. */
const example = (method: string, path: string, status: number, name: string) =>
  structuredClone(documentExample(`/v1/accounts/{account}${path}`, method, status, name)) as Record<string, unknown>;

const answer = (status: number, body: unknown): Scripted => ({ answer: { respond: { status, body } } });
const lost: Scripted = { answer: { fail: "after_write" } };

function setUp(script: Scripted[]): { fake: ScriptedFetch; acct: Account } {
  const clock = new FakeClock();
  const fake = new ScriptedFetch(script, clock);
  const acct = new Brokersocket({ apiKey: API_KEY, fetch: fake.fetch, clock, random: () => 0.5 }).account(ACCOUNT_ID);
  return { fake, acct };
}

const sentBodies = (fake: ScriptedFetch) =>
  fake.sent.map((s) => (s.body === undefined ? undefined : JSON.parse(s.body)));
const keys = (fake: ScriptedFetch) => fake.sent.map((s) => s.headers["idempotency-key"]);

const CLOSE = { volume: 0.1, type_filling: "ioc" } as const;
const closed = example("post", "/positions/{position}/close", 200, "done");
const closePending = example("post", "/positions/{position}/close", 202, "pending");
const closeUnknown = example("post", "/positions/{position}/close", 202, "unknown");

describe("what a close realized", () => {
  test("known: the closing deals' totals, typed once kind narrows", async () => {
    const { acct } = setUp([answer(200, closed)]);
    const request = await acct.positions.close(881402311, CLOSE);
    expect(request.realised).toEqual({
      kind: "known",
      status: "known",
      profit: 12.1,
      commission: -0.35,
      swap: -0.42,
      fee: 0,
      currency: "USD",
      deals: [771203498],
      raw: closed.realised,
    });
    if (request.realised?.kind !== "known") throw new Error("expected known totals");
    expectTypeOf(request.realised.profit).toEqualTypeOf<number>();
    expectTypeOf(request.realised.currency).toEqualTypeOf<string>();
  });

  test.each([
    ["pending", closePending],
    ["unknown", closeUnknown],
  ])("%s: no amounts, never 0 in their place", async (kind, body) => {
    const { acct } = setUp([answer(202, body)]);
    const request = await acct.positions.close(881402311, CLOSE);
    expect(request.realised).toEqual({ kind, status: kind, deals: [], raw: { status: kind, deals: [] } });
    expect(request.realised).not.toHaveProperty("profit");
  });

  test("a close by totals both positions' closing deals", async () => {
    const { acct } = setUp([answer(200, example("post", "/positions/{position}/close-by", 200, "done"))]);
    const request = await acct.positions.closeBy(881402311, { position_by: 881402350 });
    expect(request.realised).toMatchObject({ kind: "known", deals: [771203499, 771203500] });
  });

  test("on a netting account a market order that reduced the position carries what it realized", async () => {
    const netting = {
      ...example("post", "/orders", 200, "done"),
      realised: { status: "known", profit: -3.2, commission: -0.1, swap: 0, fee: 0, currency: "EUR", deals: [9] },
    };
    const { acct } = setUp([answer(200, netting)]);
    const request = await acct.orders.place({ symbol: "EURUSD", type: "sell", volume: 0.05 });
    expect(request.realised).toMatchObject({ kind: "known", profit: -3.2, currency: "EUR", deals: [9] });
  });

  test("a request known to have closed nothing has no `realised`", async () => {
    const { acct } = setUp([answer(200, example("post", "/orders", 200, "done"))]);
    const request = await acct.orders.place({ symbol: "EURUSD", type: "buy", volume: 0.1 });
    expect(request.realised).toBeUndefined();
    expect("realised" in request).toBe(false);
  });

  test("a status added later is `unrecognised`, its fields kept in raw", async () => {
    const realised = { status: "estimated", deals: [5], profit: 1 };
    const { acct } = setUp([answer(200, { ...closed, realised })]);
    const request = await acct.positions.close(881402311, CLOSE);
    expect(request.realised).toEqual({ kind: "unrecognised", status: "estimated", deals: [5], raw: realised });
  });

  test("a lost answer is retried with the same key, and the replay's `realised` comes back", async () => {
    const { fake, acct } = setUp([lost, answer(202, closePending)]);
    const request = await acct.positions.close(881402311, CLOSE);
    expect(request.realised?.kind).toBe("pending");
    expect(new Set(keys(fake)).size).toBe(1);
  });
});

describe("looking a request up for its `realised`", () => {
  const lookupPath = "/requests/{request}";

  test("deals not yet reported, then known: each lookup returns the request as it stands", async () => {
    const { acct } = setUp([
      answer(200, example("get", lookupPath, 200, "closed_deals_pending")),
      answer(200, example("get", lookupPath, 200, "closed")),
    ]);
    const first = await acct.requests.get("req_5f0c2a9e41d7b3a8c6e2f190");
    expect(first.kind).toBe("completed");
    expect(first.realised?.kind).toBe("pending");
    const second = await acct.requests.get("req_5f0c2a9e41d7b3a8c6e2f190");
    expect(second.realised).toMatchObject({ kind: "known", profit: 12.1 });
  });

  test("a slower answer whose deals are still awaited never takes back totals seen known", async () => {
    const { acct } = setUp([
      answer(200, example("get", lookupPath, 200, "closed")),
      answer(200, example("get", lookupPath, 200, "closed_deals_pending")),
    ]);
    await acct.requests.get("req_5f0c2a9e41d7b3a8c6e2f190");
    const slower = await acct.requests.get("req_5f0c2a9e41d7b3a8c6e2f190");
    expect(slower.realised).toMatchObject({ kind: "known", profit: 12.1 });
    expect(slower.raw.realised).toEqual({ status: "pending", deals: [] });
  });

  test("a close's pending answer, then a lookup once it settled", async () => {
    const settled = { ...closed, request: closePending.request };
    const { acct } = setUp([answer(202, closePending), answer(200, settled)]);
    const close = await acct.positions.close(881402311, CLOSE);
    expect(close.realised?.kind).toBe("pending");
    const looked = await acct.requests.wait(close.id);
    expect(looked.kind).toBe("completed");
    expect(looked.realised?.kind).toBe("known");
  });
});

describe("close-all and the kill switch", () => {
  const closeAll = "/positions/close-all";

  test("by default nothing about pending orders is sent, and the answer has no cancellation fields", async () => {
    const outcome = example("post", closeAll, 200, "flat");
    const { fake, acct } = setUp([answer(200, outcome)]);
    const result = await acct.positions.closeAll({ symbol: "EURUSD" });
    expectTypeOf(result).toEqualTypeOf<CloseAllOutcome>();
    expect(sentBodies(fake)).toEqual([{ symbol: "EURUSD" }]);
    expect(result).toEqual(outcome);
    expect(result.cancellations).toBeUndefined();
  });

  test("cancel_pending: the cancellations sent, the closes sent, and flat", async () => {
    const outcome = example("post", closeAll, 200, "flattened");
    const { fake, acct } = setUp([answer(200, outcome)]);
    const result = await acct.positions.closeAll({ cancel_pending: true });
    expectTypeOf(result).toEqualTypeOf<FlattenOutcome>();
    expectTypeOf(result.cancellations).toEqualTypeOf<FlattenOutcome["cancellations"]>();
    expect(sentBodies(fake)).toEqual([{ cancel_pending: true }]);
    expect(result.flat).toBe(true);
    expect(result.cancellations.map((c) => toTradeRequest(c.request).kind)).toEqual(["completed"]);
    expect(result.cancel_failed).toEqual([]);
    expect(result.orders_remaining).toBe(0);
    expect(result.closed.map((c) => toTradeRequest(c.request).realised?.kind)).toEqual(["known"]);
  });

  test("cancel_pending with partial failure: what was sent, what wasn't, and why it isn't flat", async () => {
    const flattened = example("post", closeAll, 200, "flattened") as unknown as FlattenOutcome;
    const outcome: FlattenOutcome = {
      ...flattened,
      flat: false,
      closed: [{ position: 881402311, request: { ...closePending, request: "req_c1" } as never }],
      failed: [{ position: 881402312, symbol: "GBPUSD", error: "symbol_busy", message: "...", retry_after: 2 }],
      cancel_failed: [
        { order: 881402377, symbol: "EURUSD", error: "not_sent", message: "...", request: "req_r1" },
        { order: 881402378, symbol: "XAUUSD", error: "deadline_reached", message: "..." },
      ],
      remaining: 1,
      orders_remaining: null,
      message: "...",
    };
    const { acct } = setUp([answer(200, outcome)]);
    const result = await acct.positions.closeAll({ cancel_pending: true, deviation: 20 });
    expect(result.flat).toBe(false);
    expect(result.closed.map((c) => toTradeRequest(c.request).realised?.kind)).toEqual(["pending"]);
    expect(result.failed.map((f) => f.position)).toEqual([881402312]);
    expect(result.cancel_failed.map((f) => [f.order, f.error, f.request ?? null])).toEqual([
      [881402377, "not_sent", "req_r1"],
      [881402378, "deadline_reached", null],
    ]);
    expect(result.orders_remaining).toBeNull();
  });

  test("a lost answer is retried with the same key and body, which sends only what never reached the broker", async () => {
    const outcome = example("post", closeAll, 200, "flattened");
    const { fake, acct } = setUp([lost, answer(200, outcome)]);
    await acct.positions.closeAll({ cancel_pending: true });
    expect(new Set(keys(fake)).size).toBe(1);
    expect(sentBodies(fake)).toEqual([{ cancel_pending: true }, { cancel_pending: true }]);
  });

  test("when every attempt may have been sent it throws OutcomeUnknown, and the same key sent again replays", async () => {
    const { fake, acct } = setUp([lost, lost, lost, answer(200, example("post", closeAll, 200, "flattened"))]);
    const error = await acct.positions.closeAll({ cancel_pending: true }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    const again = await acct.positions.closeAll({ cancel_pending: true }, { idempotencyKey: error.idempotencyKey });
    expect(again.flat).toBe(true);
    expect(new Set(keys(fake))).toEqual(new Set([error.idempotencyKey]));
  });

  test("the same key with another body is refused before anything is sent: InvalidRequest, not retried", async () => {
    const reused = example("post", closeAll, 422, "idempotency_key_reused");
    const { fake, acct } = setUp([answer(422, reused)]);
    const error = await acct.positions
      .closeAll({ cancel_pending: true }, { idempotencyKey: "flatten-1" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.code).toBe("idempotency_key_reused");
    expect(error.idempotencyKey).toBe("flatten-1");
    expect(fake.sent).toHaveLength(1);
  });

  test("cancel_pending takes no filter: FlattenAccountBody refuses one, and the API answers 422 if sent anyway", async () => {
    // @ts-expect-error: cancel_pending flattens the whole account, so it takes no symbol.
    const withSymbol: FlattenAccountBody = { cancel_pending: true, symbol: "EURUSD" };
    // @ts-expect-error: nor a side.
    const withSide: FlattenAccountBody = { cancel_pending: true, side: "buy" };
    expect([withSymbol, withSide]).toHaveLength(2);
    const refusal = { error: "invalid_request", message: "cancel_pending takes no symbol, side or magic" };
    const { fake, acct } = setUp([answer(422, refusal)]);
    const error = await acct.positions.closeAll({ cancel_pending: true, symbol: "EURUSD" }).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.code).toBe("invalid_request");
    expect(fake.sent).toHaveLength(1);
  });

  test("the kill switch's closes carry what they realized, typed through toTradeRequest", async () => {
    const outcome = example("post", "/kill-switch", 200, "flat") as unknown as KillSwitchOutcome;
    const { acct } = setUp([answer(200, outcome)]);
    const result = await acct.killSwitch.engage();
    const realised = result.closed.map((c) => toTradeRequest(c.request).realised);
    expectTypeOf(realised).toEqualTypeOf<Array<RealisedOutcome | undefined>>();
    expect(realised).toMatchObject([{ kind: "known", profit: 12.1, deals: [771203498] }]);
  });
});

describe("MT5 orders that leave type_filling out", () => {
  const ORDER = { symbol: "EURUSD", type: "buy", volume: 0.1 } as const;

  test("the order goes without type_filling, and sent.type_filling says the mode the symbol gave", async () => {
    const done = example("post", "/orders", 200, "done");
    const { fake, acct } = setUp([answer(200, done)]);
    const request: TradeRequest = await acct.orders.place(ORDER);
    expect(sentBodies(fake)).toEqual([ORDER]);
    expect(request.sent.type_filling).toBe("ioc");
  });

  test("a mode named is sent as it is", async () => {
    const { fake, acct } = setUp([answer(200, example("post", "/orders", 200, "done"))]);
    await acct.orders.place({ ...ORDER, type: "buy_limit", price: 1.05, type_filling: "return" });
    expect(sentBodies(fake)[0]).toMatchObject({ type_filling: "return" });
  });

  test("filling_unavailable: InvalidRequest with the key, one attempt, nothing sent", async () => {
    const { fake, acct } = setUp([answer(422, example("post", "/orders", 422, "filling_unavailable"))]);
    const error = await acct.orders.place(ORDER, { idempotencyKey: "order-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.code).toBe("filling_unavailable");
    expect(error.idempotencyKey).toBe("order-1");
    expect(fake.sent).toHaveLength(1);
  });

  test("filling_unavailable after a lost attempt is still OutcomeUnknown: that attempt may have been sent", async () => {
    const { fake, acct } = setUp([lost, answer(422, example("post", "/orders", 422, "filling_unavailable"))]);
    const error = await acct.orders.place(ORDER).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(InvalidRequest);
    expect(fake.sent).toHaveLength(2);
  });

  test("a symbol the broker doesn't have: NotFound with the key, nothing sent", async () => {
    const { fake, acct } = setUp([answer(404, example("post", "/orders", 404, "no_such_symbol"))]);
    const error = await acct.orders.place({ ...ORDER, symbol: "XAUUSD.r" }).catch((e) => e);
    expect(error).toBeInstanceOf(NotFound);
    expect(error.code).toBe("no_such_symbol");
    expect(error.idempotencyKey).toBeDefined();
    expect(fake.sent).toHaveLength(1);
  });

  test("a terminal refusal placing an order that names its mode is read as maybe sent: no symbol read", async () => {
    const terminalError = answer(503, example("post", "/orders", 503, "terminal_error"));
    const { fake, acct } = setUp([terminalError, terminalError, terminalError]);
    const error = await acct.orders.place({ ...ORDER, type_filling: "ioc" }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(TerminalError);
    expect(new Set(keys(fake)).size).toBe(1);
    expect(fake.sent).toHaveLength(3);
  });

  test("terminal_error from the symbol read for a mode left out: retried once with the same key, nothing sent", async () => {
    const terminalError = answer(503, example("post", "/orders", 503, "terminal_error"));
    const { fake, acct } = setUp([terminalError, terminalError]);
    const error = await acct.orders.place(ORDER, { idempotencyKey: "order-2" }).catch((e) => e);
    expect(error).toBeInstanceOf(TerminalError);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("order-2");
    expect(keys(fake)).toEqual(["order-2", "order-2"]);
  });

  test("terminal_timeout from that read: retried like any refusal before sending, then thrown with the key", async () => {
    const timeout = answer(504, example("post", "/orders", 504, "terminal_timeout"));
    const { fake, acct } = setUp([timeout, timeout, answer(200, example("post", "/orders", 200, "done"))]);
    const request = await acct.orders.place({ ...ORDER, type_filling: null });
    expect(request.kind).toBe("completed");
    expect(fake.sent).toHaveLength(3);
    const again = setUp([timeout, timeout, timeout]);
    const error = await again.acct.orders.place(ORDER).catch((e) => e);
    expect(error).toBeInstanceOf(TerminalTimeout);
    expect(error.idempotencyKey).toBeDefined();
  });

  test("a terminal refusal after a lost attempt is still OutcomeUnknown", async () => {
    const terminalError = answer(503, example("post", "/orders", 503, "terminal_error"));
    const { acct } = setUp([lost, terminalError, terminalError]);
    const error = await acct.orders.place(ORDER).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(TerminalError);
  });

  test("a check without type_filling is refused the same way: InvalidRequest, not retried", async () => {
    const { fake, acct } = setUp([answer(422, example("post", "/orders/check", 422, "filling_unavailable"))]);
    const error = await acct.orders.check(ORDER).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error).toMatchObject({ code: "filling_unavailable", status: 422 });
    expect(fake.sent).toHaveLength(1);
  });

  test("the terminal's refusal on a check is retried once, then thrown: nothing was sent", async () => {
    const terminalError = answer(503, example("post", "/orders/check", 503, "terminal_error"));
    const { fake, acct } = setUp([terminalError, terminalError]);
    await expect(acct.orders.check(ORDER)).rejects.toBeInstanceOf(TerminalError);
    expect(fake.sent).toHaveLength(2);
  });
});

describe("MT5 closes that leave type_filling out", () => {
  const TICKET = 881402311;
  const closeAnswer = (status: number, name: string) =>
    answer(status, example("post", "/positions/{position}/close", status, name));
  const terminalError = closeAnswer(503, "terminal_error");
  const timeout = closeAnswer(504, "terminal_timeout");

  test.each([
    ["the whole position", 0.1],
    ["part of it", 0.04],
  ])("closing %s may leave type_filling out, and sent.type_filling says the mode sent", async (_label, volume) => {
    const done = { ...closed, sent: { ...(closed.sent as object), volume, type_filling: "fok" } };
    const { fake, acct } = setUp([answer(200, done)]);
    const request = await acct.positions.close(TICKET, { volume });
    expect(sentBodies(fake)).toEqual([{ volume }]);
    expect(request.sent.type_filling).toBe("fok");
  });

  test("closing with a mode named sends it as it is", async () => {
    const { fake, acct } = setUp([answer(200, closed)]);
    await acct.positions.close(TICKET, { volume: 0.1, type_filling: "return" });
    expect(sentBodies(fake)).toEqual([{ volume: 0.1, type_filling: "return" }]);
  });

  test("filling_unavailable: InvalidRequest with the key, one attempt, nothing sent", async () => {
    const { fake, acct } = setUp([closeAnswer(422, "filling_unavailable")]);
    const error = await acct.positions.close(TICKET, { volume: 0.1 }, { idempotencyKey: "close-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.code).toBe("filling_unavailable");
    expect(error.idempotencyKey).toBe("close-1");
    expect(fake.sent).toHaveLength(1);
  });

  test("a symbol the broker doesn't have: NotFound with the key, one attempt, nothing sent", async () => {
    const { fake, acct } = setUp([closeAnswer(404, "no_such_symbol")]);
    const error = await acct.positions.close(TICKET, { volume: 0.1 }, { idempotencyKey: "close-2" }).catch((e) => e);
    expect(error).toBeInstanceOf(NotFound);
    expect(error.code).toBe("no_such_symbol");
    expect(error.idempotencyKey).toBe("close-2");
    expect(fake.sent).toHaveLength(1);
  });

  test("terminal_error from the symbol read: retried once with the same key, then thrown with it", async () => {
    const { fake, acct } = setUp([terminalError, terminalError]);
    const error = await acct.positions.close(TICKET, { volume: 0.1 }, { idempotencyKey: "close-3" }).catch((e) => e);
    expect(error).toBeInstanceOf(TerminalError);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("close-3");
    expect(keys(fake)).toEqual(["close-3", "close-3"]);
  });

  test("terminal_timeout: retried like any refusal before sending, then thrown with the key", async () => {
    const { fake, acct } = setUp([timeout, timeout, answer(200, closed)]);
    const request = await acct.positions.close(TICKET, { volume: 0.1, type_filling: null });
    expect(request.kind).toBe("completed");
    expect(new Set(keys(fake)).size).toBe(1);
    expect(fake.sent).toHaveLength(3);
    const again = setUp([timeout, timeout, timeout]);
    const error = await again.acct.positions.close(TICKET, { volume: 0.1 }).catch((e) => e);
    expect(error).toBeInstanceOf(TerminalTimeout);
    expect(error.idempotencyKey).toBeDefined();
  });

  test("a terminal refusal after a lost attempt is still OutcomeUnknown", async () => {
    const { acct } = setUp([lost, terminalError, terminalError]);
    const error = await acct.positions.close(TICKET, { volume: 0.1 }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(TerminalError);
  });

  test("terminal_error on a close that names its mode is read as maybe sent: no symbol read", async () => {
    const { fake, acct } = setUp([terminalError, terminalError, terminalError]);
    const error = await acct.positions.close(TICKET, CLOSE).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(TerminalError);
    expect(new Set(keys(fake)).size).toBe(1);
    expect(fake.sent).toHaveLength(3);
  });

  test("terminal_timeout on a close that names its mode is still from the position read: nothing sent", async () => {
    const { fake, acct } = setUp([timeout, timeout, timeout]);
    const error = await acct.positions.close(TICKET, CLOSE, { idempotencyKey: "close-4" }).catch((e) => e);
    expect(error).toBeInstanceOf(TerminalTimeout);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("close-4");
    expect(fake.sent).toHaveLength(3);
  });
});
