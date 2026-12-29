import type { FetchLike } from "./attempt.js";
import { Copiers, Rules, Webhooks } from "./control.js";
import { APIError, APITimeoutError, BrokersocketError } from "./errors.js";
import type { OperationId } from "./generated/tables.js";
import { HostedEas } from "./hosted-eas.js";
import { Journal } from "./journal.js";
import { SYMBOL_READ_CODES } from "./policy.js";
import { PriceStream, type PriceStreamOptions, type StreamContext, type WebSocketFactory } from "./prices.js";
import {
  type CallOptions,
  type CallSpec,
  type Clock,
  checkTradeKey,
  environmentKey,
  realClock,
  refuseBrowser,
  runtimeName,
  Sender,
  type TradeCallOptions,
} from "./sender.js";
import { isFinal, isOutstanding, type TradeRequest } from "./trade-request.js";
import type {
  AccountView,
  BarView,
  CheckView,
  CloseAllOutcome,
  CloseAllPositions,
  CloseByBody,
  ClosePositionBody,
  DealView,
  EngageKillSwitchBody,
  FlattenAccountBody,
  FlattenOutcome,
  HistoryOrderView,
  KillSwitchOutcome,
  KillSwitchView,
  ModifyOrderBody,
  PendingOrderView,
  PlaceOrderBody,
  PositionLevelsBody,
  PositionView,
  SymbolSummaryView,
  SymbolView,
  TickView,
  Timeframe,
} from "./types.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "https://api.brokersocket.com";
export type { CallOptions, CallSpec, Clock, TradeCallOptions } from "./sender.js";
export { newKey } from "./sender.js";

export interface ClientOptions {
  /** Your workspace's API key. Defaults to the BROKERSOCKET_API_KEY environment variable. */
  apiKey?: string;
  /** Defaults to https://api.brokersocket.com. */
  baseUrl?: string;
  /**
   * How long one attempt may take. Defaults to 40000 (the API itself waits up to 30 s), and to 95000
   * for copier, rules and hosted EA calls, which can wait on accounts' hosts for up to 90 s.
   */
  timeoutMs?: number;
  /** Retries after the first attempt. Defaults to 2; 0 turns retries off. */
  maxRetries?: number;
  /** No new attempt starts this long after the first one. Defaults to 60000. */
  retryDeadlineMs?: number;
  /**
   * The fetch to use. Defaults to the runtime's own. A custom one must make exactly one attempt per
   * call and not follow redirects; its failures count as possibly sent unless it marks an error
   * with markNotSent.
   */
  fetch?: FetchLike;
  /**
   * Opens a price stream's WebSocket, sending the headers it is given. Defaults to the runtime's own
   * WebSocket (Node 22 and later). It must not follow redirects.
   */
  webSocket?: WebSocketFactory;
  /** Defaults to the real clock. */
  clock?: Clock;
  /** A random number from 0 (included) to 1 (excluded), for the jitter between retries. */
  random?: () => number;
}

function nonEmpty(name: string, value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function wholeNumber(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a whole number of 0 or more`);
  }
  return value;
}

type Send = (spec: CallSpec, options?: TradeCallOptions) => Promise<unknown>;

/** How long a copier, rules or hosted EA call may take by default: the gateway gives one up to 90 s. */
const CONTROL_TIMEOUT_MS = 95_000;

/**
 * The Brokersocket API client. An account's calls are on a handle from `account(id)`; the workspace's
 * Trade copiers, webhooks, automation rules, Journal and Hosted EAs are on `copiers`, `webhooks`,
 * `rules`, `journal` and `hostedEas`.
 *
 * ```ts
 * const client = new Brokersocket() // reads BROKERSOCKET_API_KEY
 * const acct = client.account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f")
 * console.log(await acct.get())
 * console.log(await client.copiers.list())
 * ```
 */
export class Brokersocket {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryDeadlineMs: number;
  /** The workspace's Trade copiers. */
  readonly copiers: Copiers;
  /** The workspace's webhooks. */
  readonly webhooks: Webhooks;
  /** The workspace's automation rules. */
  readonly rules: Rules;
  /** The workspace's Journal: its trades, statistics, playbooks, tags and days. */
  readonly journal: Journal;
  /** The Expert Advisors the workspace's accounts host. */
  readonly hostedEas: HostedEas;
  // Private fields stay out of console.log and util.inspect, so the key is never printed.
  readonly #apiKey: string;
  readonly #transport: { fetch: FetchLike; runtimeFetch: boolean };
  readonly #webSocket: WebSocketFactory | undefined;
  readonly #clock: Clock;
  readonly #random: () => number;
  readonly #userAgent: string;
  readonly #sender: Sender;

  constructor(options: ClientOptions = {}) {
    refuseBrowser("Brokersocket");
    const apiKey = options.apiKey ?? environmentKey("BROKERSOCKET_API_KEY");
    if (!apiKey) {
      throw new BrokersocketError("No API key: pass apiKey, or set the BROKERSOCKET_API_KEY environment variable.");
    }
    // Checked here so that a malformed key never reaches fetch, whose header errors quote the value.
    if (typeof apiKey !== "string" || !/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new BrokersocketError(
        "The API key isn't valid: it has spaces, line breaks or other characters a key never has.",
      );
    }
    this.#apiKey = apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 40_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryDeadlineMs = options.retryDeadlineMs ?? 60_000;
    this.#transport = {
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      runtimeFetch: options.fetch === undefined,
    };
    this.#webSocket = options.webSocket;
    this.#clock = options.clock ?? realClock;
    this.#random = options.random ?? Math.random;
    this.#userAgent = `brokersocket-node/${VERSION} ${runtimeName()}`;
    this.#sender = new Sender({
      apiKey,
      baseUrl: this.baseUrl,
      userAgent: this.#userAgent,
      transport: this.#transport,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      retryDeadlineMs: this.retryDeadlineMs,
      clock: this.#clock,
      random: this.#random,
      keyFor: checkTradeKey,
    });
    const control = {
      send: (spec: CallSpec, callOptions?: CallOptions) => this.#send(spec, callOptions),
      controlTimeoutMs: options.timeoutMs ?? CONTROL_TIMEOUT_MS,
    };
    this.copiers = new Copiers(control);
    this.webhooks = new Webhooks(control);
    this.rules = new Rules(control);
    this.journal = new Journal(control);
    this.hostedEas = new HostedEas(control);
  }

  /** A handle for one account, MT5, MT4 or cTrader, by its id (`acc_` and 32 hex characters). */
  account(id: string): Account {
    const accountId = nonEmpty("The account id", id);
    const prefix = `/v1/accounts/${encodeURIComponent(accountId)}`;
    return new Account(accountId, {
      send: (spec, options) => this.#send({ ...spec, path: prefix + spec.path }, options),
      clock: this.#clock,
      timeoutMs: this.timeoutMs,
      stream: {
        url: `${this.baseUrl}${prefix}/prices/stream`,
        headers: { Authorization: `Bearer ${this.#apiKey}`, "User-Agent": this.#userAgent },
        transport: this.#transport,
        webSocket: this.#webSocket,
        clock: this.#clock,
        random: this.#random,
        timeoutMs: this.timeoutMs,
      },
    });
  }

  /** Sends one call, with retries. */
  #send(spec: CallSpec, options: TradeCallOptions = {}): Promise<unknown> {
    return this.#sender.send(spec, options);
  }
}

/** How many settled requests an account handle remembers, to rank slower answers against. */
const SETTLED_REMEMBERED = 1000;

/** Options for `requests.wait`. */
export interface WaitOptions {
  /** How long to wait for a final state. Defaults to 30000. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface AccountContext {
  /** Sends a call whose `path` is under /v1/accounts/{account}. */
  send: Send;
  clock: Clock;
  timeoutMs: number;
  /** For the account's price streams. */
  stream: StreamContext;
}

/** The calls for one account. Get one with `Brokersocket.account(id)`. */
export class Account {
  readonly id: string;
  readonly #send: Send;
  readonly #context: AccountContext;

  /** Use `Brokersocket.account(id)` rather than this. */
  constructor(id: string, context: AccountContext) {
    this.id = id;
    this.#context = context;
    this.#send = context.send;
  }

  async #trade(
    operation: OperationId,
    method: CallSpec["method"],
    path: string,
    body: unknown,
    options?: TradeCallOptions,
    readAsUnknown?: readonly string[],
  ): Promise<TradeRequest> {
    const spec: CallSpec = { call: "trade", method, path, operation };
    if (body !== undefined) spec.body = body;
    if (readAsUnknown !== undefined) spec.readAsUnknown = readAsUnknown;
    return this.#reconcile((await this.#send(spec, options)) as TradeRequest);
  }

  /** Requests seen final, by id, most recent last: a slower outstanding answer can't undo them. */
  readonly #settled = new Map<string, TradeRequest>();

  /**
   * Ranks what is known about a request: outstanding below final. A request seen final (in an
   * earlier answer) is never moved back to pending or unknown by a slower answer, and totals seen
   * `known` are never taken back by one whose closing deals are still awaited.
   */
  #reconcile(answer: TradeRequest): TradeRequest {
    let request = answer;
    if (isFinal(request)) {
      const realised = this.#settled.get(request.id)?.realised;
      const awaited = request.realised?.kind === "pending" || request.realised?.kind === "unknown";
      if (realised?.kind === "known" && awaited) request = { ...request, realised };
      this.#settled.delete(request.id);
      this.#settled.set(request.id, request);
      if (this.#settled.size > SETTLED_REMEMBERED) {
        const oldest = this.#settled.keys().next().value;
        if (oldest !== undefined) this.#settled.delete(oldest);
      }
      return request;
    }
    const known = this.#settled.get(request.id);
    if (!known || !isOutstanding(request)) return request;
    const settled: TradeRequest = { ...known };
    delete settled.idempotencyKey;
    delete settled.httpStatus;
    if (request.idempotencyKey !== undefined) settled.idempotencyKey = request.idempotencyKey;
    return settled;
  }

  /**
   * The account: login, platform (`mt5`, `mt4` or `ctrader`), status, connection, and balance, equity
   * and margin.
   */
  async get(options?: CallOptions): Promise<AccountView> {
    return this.#send({ call: "read", method: "GET", path: "" }, options) as Promise<AccountView>;
  }

  readonly positions = {
    /** Open positions. */
    list: async (options?: CallOptions): Promise<PositionView[]> =>
      this.#send({ call: "read", method: "GET", path: "/positions" }, options) as Promise<PositionView[]>,
    /**
     * Closes every open position that matches the filters (all of them with none). Pending orders are
     * left alone unless the body has `cancel_pending: true`, which flattens the whole account: it
     * cancels every pending order, closes every position (one an order opened while it was being
     * canceled too), and the answer adds `cancellations`, `cancel_failed` and `orders_remaining`.
     * On MT5, without `type_filling` each close takes its symbol's mode as `close` does, but is
     * never refused for it: when the symbol can't decide, the close goes with `return`.
     *
     * Sending the same `idempotencyKey` (and the same body) again sends only what never reached the
     * broker (`failed`, `cancel_failed`), never a second close or removal, and never touches anything
     * opened since: the recorded requests come back instead. A new key reads the account again, so
     * use one to retry a rejected close or to close exposure that appeared after the first call.
     */
    closeAll: ((body?: CloseAllPositions, options?: TradeCallOptions): Promise<CloseAllOutcome> => {
      const spec: CallSpec = {
        call: "trade",
        method: "POST",
        path: "/positions/close-all",
        operation: "close_all_positions",
        successJson: true,
      };
      if (body !== undefined) spec.body = body;
      return this.#send(spec, options) as Promise<CloseAllOutcome>;
    }) as CloseAll,
    /** Sets a position's stop loss and take profit (0 removes one). */
    setLevels: async (ticket: number, levels: PositionLevelsBody, options?: TradeCallOptions): Promise<TradeRequest> =>
      this.#trade("set_position_levels", "PATCH", ticketPath("/positions", ticket), levels, options),
    /**
     * Closes all or part of a position. On MT5 `type_filling` may be left out, as on a market order
     * in `orders.place`: the position's symbol decides, and `sent.type_filling` says the mode sent.
     * When the symbol can't decide it raises InvalidRequest with the code `filling_unavailable`, or
     * NotFound with `no_such_symbol` when the broker has no such symbol, with nothing sent. A mode you
     * name is sent as it is. `realised` totals the closing deals once all are known; while it is
     * `pending` or `unknown`, look the request up later.
     */
    close: async (ticket: number, body: ClosePositionBody, options?: TradeCallOptions): Promise<TradeRequest> =>
      // A named mode means no symbol read, though the position is still read first.
      this.#trade(
        "close_position",
        "POST",
        `${ticketPath("/positions", ticket)}/close`,
        body,
        options,
        namesFilling(body) ? SYMBOL_READ_CODES.close_position : undefined,
      ),
    /**
     * Closes a position by an opposite one (`position_by`). `realised` totals the closing deals of both
     * positions. On a cTrader account it raises InvalidRequest with the code
     * `not_supported_on_ctrader`, and nothing is sent.
     */
    closeBy: async (ticket: number, body: CloseByBody, options?: TradeCallOptions): Promise<TradeRequest> =>
      this.#trade("close_by", "POST", `${ticketPath("/positions", ticket)}/close-by`, body, options),
  };

  readonly orders = {
    /** Pending orders. */
    list: async (options?: CallOptions): Promise<PendingOrderView[]> =>
      this.#send({ call: "read", method: "GET", path: "/orders" }, options) as Promise<PendingOrderView[]>,
    /**
     * Sends a trade request: a market order, or a pending order. On MT5 `type_filling` may be left out:
     * the symbol decides (a market order `fok`, else `ioc`, else by its execution; a pending order
     * `return`), and `sent.type_filling` says the mode sent. A mode you name is sent as it is. When the
     * symbol can't decide, it raises InvalidRequest with the code `filling_unavailable`, and nothing
     * is sent. On a netting account the answer can carry `realised`, as the order may reduce or close
     * the symbol's position.
     */
    place: async (order: PlaceOrderBody, options?: TradeCallOptions): Promise<TradeRequest> =>
      // A named mode means no symbol read, so a terminal refusal can't be that read's.
      this.#trade(
        "place_order",
        "POST",
        "/orders",
        order,
        options,
        namesFilling(order) ? SYMBOL_READ_CODES.place_order : undefined,
      ),
    /**
     * Checks an order without sending it: margin, and whether MT5 would accept it. An order without
     * `type_filling` is checked with the mode `place` would send (`sent.type_filling`), or refused as
     * it would be. MT5 accounts only: it raises InvalidRequest with the code `not_supported_on_mt4` on
     * an MT4 account, and `not_supported_on_ctrader` on a cTrader account.
     */
    check: async (order: PlaceOrderBody, options?: CallOptions): Promise<CheckView> =>
      this.#send({ call: "read", method: "POST", path: "/orders/check", body: order }, options) as Promise<CheckView>,
    /** Changes a pending order's price, stops and expiry. */
    modify: async (ticket: number, body: ModifyOrderBody, options?: TradeCallOptions): Promise<TradeRequest> =>
      this.#trade("modify_order", "PATCH", ticketPath("/orders", ticket), body, options),
    /** Deletes a pending order. */
    cancel: async (ticket: number, options?: TradeCallOptions): Promise<TradeRequest> =>
      this.#trade("cancel_order", "DELETE", ticketPath("/orders", ticket), undefined, options),
  };

  readonly requests = {
    /** A recorded trade request, by id, whatever its state, with what it realized so far. */
    get: async (id: string, options?: CallOptions): Promise<TradeRequest> =>
      this.#reconcile(
        (await this.#send(
          { call: "lookup", method: "GET", path: `/requests/${encodeURIComponent(nonEmpty("The request id", id))}` },
          options,
        )) as TradeRequest,
      ),
    /**
     * Looks the request up until it is final or `timeoutMs` passes, then returns it as it stands
     * (still `pending` or `unknown`, perhaps). It never throws for "still pending" and sends nothing
     * but lookups. A 401 or 404 throws; other failures keep it polling until the timeout.
     */
    wait: async (id: string, options: WaitOptions = {}): Promise<TradeRequest> => this.#wait(id, options),
  };

  async #wait(id: string, { timeoutMs = 30_000, signal }: WaitOptions): Promise<TradeRequest> {
    nonEmpty("The request id", id);
    if (typeof timeoutMs !== "number" || !(timeoutMs > 0) || !Number.isFinite(timeoutMs)) {
      throw new TypeError("timeoutMs must be a number of milliseconds above 0");
    }
    if (signal?.aborted) throw signal.reason;
    const { clock } = this.#context;
    const deadline = clock.now() + timeoutMs;
    let interval = 250;
    let latest: TradeRequest | undefined;
    let lastError: unknown;
    for (;;) {
      const remaining = deadline - clock.now();
      if (remaining <= 0) {
        if (signal?.aborted) throw signal.reason;
        if (latest) return latest;
        throw lastError ?? new APITimeoutError(`No lookup of ${id} answered within ${timeoutMs / 1000} s`);
      }
      // Each lookup is one attempt, bounded by the time left.
      const lookupOptions: CallOptions = {
        maxRetries: 0,
        timeoutMs: Math.min(this.#context.timeoutMs, remaining),
      };
      if (signal !== undefined) lookupOptions.signal = signal;
      try {
        latest = await this.requests.get(id, lookupOptions);
        if (isFinal(latest)) return latest;
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        // A 401 or 404 won't mend, whatever its code (or none).
        if (error instanceof APIError && (error.status === 401 || error.status === 404)) throw error;
        lastError = error;
      }
      const left = deadline - clock.now();
      if (left <= 0) {
        if (signal?.aborted) throw signal.reason;
        if (latest) return latest;
        throw lastError ?? new APITimeoutError(`No lookup of ${id} answered within ${timeoutMs / 1000} s`);
      }
      await clock.sleep(Math.min(interval, left), signal);
      interval = Math.min(interval * 1.5, 2000);
    }
  }

  readonly history = {
    /** Deals from `from` to `to`, both broker server time in whole seconds, both included. */
    deals: async (range: HistoryRange, options?: CallOptions): Promise<DealView[]> =>
      this.#send({ call: "read", method: "GET", path: `/history/deals${historyQuery(range)}` }, options) as Promise<
        DealView[]
      >,
    /** Past orders from `from` to `to`, both broker server time in whole seconds, both included. */
    orders: async (range: HistoryRange, options?: CallOptions): Promise<HistoryOrderView[]> =>
      this.#send({ call: "read", method: "GET", path: `/history/orders${historyQuery(range)}` }, options) as Promise<
        HistoryOrderView[]
      >,
  };

  readonly symbols = {
    /** Every symbol the broker has. */
    list: async (options?: CallOptions): Promise<SymbolSummaryView[]> =>
      this.#send({ call: "read", method: "GET", path: "/symbols" }, options) as Promise<SymbolSummaryView[]>,
    /** A symbol's specification, by its name exactly as the broker writes it. */
    get: async (name: string, options?: CallOptions): Promise<SymbolView> =>
      this.#send({ call: "read", method: "GET", path: symbolPath(name) }, options) as Promise<SymbolView>,
    /** A symbol's current price. */
    tick: async (name: string, options?: CallOptions): Promise<TickView> =>
      this.#send({ call: "read", method: "GET", path: `${symbolPath(name)}/tick` }, options) as Promise<TickView>,
    /** Price bars (candles) from the terminal's history, oldest first. */
    bars: async (name: string, query: BarsQuery, options?: CallOptions): Promise<BarView[]> =>
      this.#send(
        { call: "read", method: "GET", path: `${symbolPath(name)}/bars${barsQuery(query)}` },
        options,
      ) as Promise<BarView[]>,
  };

  readonly prices = {
    /**
     * Opens a live price stream for `symbols` (none to start with, by default): a WebSocket that
     * pushes the account's prices as the broker sends them. Iterate it with `for await`. It
     * reconnects on its own after a drop, asking for the same symbols, and ends on a refusal that
     * won't mend (a revoked key, a removed account). Server side only: the key goes in a header.
     */
    stream: (symbols: readonly string[] = [], options: PriceStreamOptions = {}): PriceStream =>
      new PriceStream(this.#context.stream, symbols, options),
  };

  readonly killSwitch = {
    /** Whether the account's kill switch is engaged. */
    get: async (options?: CallOptions): Promise<KillSwitchView> =>
      this.#send({ call: "read", method: "GET", path: "/kill-switch" }, options) as Promise<KillSwitchView>,
    /**
     * Blocks new exposure first, then stops any Hosted EAs, then deletes every pending order and
     * closes every position. On MT5 each close takes its symbol's filling mode, or `return` when
     * the symbol can't decide one: it is never held back for it. It takes no key and is safe to
     * repeat: engaging again retries whatever is left. Each close in `closed` carries what it
     * realized so far: `toTradeRequest(item.request).realised` types it.
     *
     * When the account's Hosted EAs can't be stopped, it throws `Unavailable` with the code
     * `hosted_ea_not_stopped` after the retries: the switch is engaged and blocks new orders, but
     * the EAs may still trade and nothing was canceled or closed. The view is in
     * `error.body.kill_switch`; engage it again shortly to stop them and close what is open.
     */
    engage: async (body?: EngageKillSwitchBody, options?: CallOptions): Promise<KillSwitchOutcome> => {
      const spec: CallSpec = { call: "read", method: "POST", path: "/kill-switch" };
      if (body !== undefined) spec.body = body;
      return this.#send(spec, options) as Promise<KillSwitchOutcome>;
    },
    /**
     * Lifts the account's kill switch: new orders and changes to pending orders are accepted again,
     * unless the account is close-only for an overdue payment (`billing_hold`). It takes off only
     * the lock put on by engaging the switch: when a rule holds it too, the answer still has
     * `engaged: true`, the rules in `locks`, and a `message` naming them.
     */
    lift: async (options?: CallOptions): Promise<KillSwitchView> =>
      this.#send({ call: "read", method: "DELETE", path: "/kill-switch" }, options) as Promise<KillSwitchView>,
  };
}

/**
 * `positions.closeAll`: with `cancel_pending: true` (and no filter) the answer always has the
 * cancellation fields.
 */
export interface CloseAll {
  (body: FlattenAccountBody, options?: TradeCallOptions): Promise<FlattenOutcome>;
  (body?: CloseAllPositions, options?: TradeCallOptions): Promise<CloseAllOutcome>;
}

/** A history range: broker server time in whole seconds, both ends included. */
export interface HistoryRange {
  from: number;
  to: number;
}

/** Which bars to read: the bar size, and how many or which span, oldest first. */
export interface BarsQuery {
  timeframe: Timeframe;
  /** How many bars, 1 to 1000. 100 if left out. */
  count?: number;
  /** The earliest bar's open time, broker server time in whole seconds, included. */
  from?: number;
  /** The latest bar's open time, broker server time in whole seconds, included. Not before `from`. */
  to?: number;
}

function barsQuery({ timeframe, count, from, to }: BarsQuery): string {
  const parts = [`timeframe=${encodeURIComponent(nonEmpty("The timeframe", timeframe))}`];
  if (count !== undefined) {
    const bars = wholeNumber("count", count);
    if (bars < 1) throw new TypeError("count must be 1 or more");
    parts.push(`count=${bars}`);
  }
  if (from !== undefined) parts.push(`from=${wholeNumber("from", from)}`);
  if (to !== undefined) parts.push(`to=${wholeNumber("to", to)}`);
  return `?${parts.join("&")}`;
}

function historyQuery({ from, to }: HistoryRange): string {
  return `?from=${wholeNumber("from", from)}&to=${wholeNumber("to", to)}`;
}

function namesFilling(body: PlaceOrderBody | ClosePositionBody): boolean {
  return body.type_filling !== undefined && body.type_filling !== null;
}

function ticketPath(prefix: string, ticket: number): string {
  return `${prefix}/${wholeNumber("The ticket", ticket)}`;
}

function symbolPath(name: string): string {
  return `/symbols/${encodeURIComponent(nonEmpty("The symbol", name))}`;
}
