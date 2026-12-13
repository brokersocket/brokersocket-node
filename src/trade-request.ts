import { BrokersocketError, isRecord } from "./errors.js";
import { REQUEST_STATES, type RequestState } from "./generated/tables.js";
import type { ErrorBody, HandSettlement, RealisedKnown, RequestView, SentRequest, TradeResult } from "./types.js";

/** `kind`: a request's state when this SDK knows it, or `"unrecognised"` for a state added later. */
export type TradeRequestKind = RequestState | "unrecognised";

/**
 * `kind` of what a request realised: `known` once every closing deal is known, `pending` or `unknown`
 * while they aren't (no amounts then), or `"unrecognised"` for a status added later.
 */
export type RealisedKind = "known" | "pending" | "unknown" | "unrecognised";

interface RealisedBase<Kind extends RealisedKind> {
  /** Closed: a `switch` on it narrows to the amounts, which only `known` has. */
  kind: Kind;
  /** The wire's status, untouched. */
  status: string;
  /** The closing deals' tickets: all of them when `known`, else those known so far (perhaps none). */
  deals: number[];
  /** The whole object, untouched. */
  raw: Record<string, unknown>;
}

/**
 * What a request realised, from the broker's closing deals: a request's `realised`. A close and a close
 * by carry it, and on a netting account so do a market order and a filled pending order. `pending`
 * and `unknown` never carry amounts (never 0 in their place): look the request up again later.
 */
export type RealisedOutcome =
  | (RealisedBase<"known"> & {
      /** In `currency`, summed over the closing deals, as are the other amounts. */
      profit: number;
      commission: number;
      swap: number;
      fee: number;
      /** The account's currency. */
      currency: string;
    })
  | RealisedBase<"pending">
  | RealisedBase<"unknown">
  | RealisedBase<"unrecognised">;

interface TradeRequestBase<Kind extends TradeRequestKind, Result> {
  /** Closed: a `switch` on it narrows `result`. */
  kind: Kind;
  /** The request's id (the wire's `request`). */
  id: string;
  /** The wire's state, untouched: one of the known states, or anything a newer API sends. */
  state: string;
  sent: SentRequest;
  result: Result;
  message: string;
  error?: string | null;
  settlement?: RequestView["settlement"];
  /**
   * What the request realised, as the answer had it. Left out when the request is known to have closed
   * nothing (or was recorded before the API reported it).
   */
  realised?: RealisedOutcome;
  /** The key the trade call sent. Unset on lookups: the wire never carries it. */
  idempotencyKey?: string;
  /** The HTTP status of the answer it came from. */
  httpStatus?: number;
  /** The whole body, untouched. */
  raw: Record<string, unknown>;
}

/**
 * A recorded trade request, whatever its state. A trade call returns one for every answer that is a
 * recorded request, rejections included; an exception means no recorded request is in hand.
 */
export type TradeRequest =
  | TradeRequestBase<"completed", TradeResult>
  | TradeRequestBase<"placed", TradeResult>
  | TradeRequestBase<"partial", TradeResult>
  | TradeRequestBase<"rejected", TradeResult>
  | TradeRequestBase<"not_sent", ErrorBody>
  | TradeRequestBase<"not_executed", ErrorBody | HandSettlement>
  | TradeRequestBase<"executed", HandSettlement>
  | TradeRequestBase<"pending", null>
  | TradeRequestBase<"unknown", null>
  | TradeRequestBase<"unrecognised", unknown>;

const KNOWN_STATES: ReadonlySet<string> = new Set(REQUEST_STATES);
const REALISED_KINDS: ReadonlySet<string> = new Set(["known", "pending", "unknown"]);
const ACCEPTED: ReadonlySet<TradeRequestKind> = new Set(["completed", "placed", "partial"]);
const OUTSTANDING: ReadonlySet<TradeRequestKind> = new Set(["pending", "unknown"]);
const FINAL: ReadonlySet<TradeRequestKind> = new Set([
  "completed",
  "placed",
  "partial",
  "rejected",
  "not_sent",
  "not_executed",
  "executed",
]);
const NOT_ACCEPTED: ReadonlySet<TradeRequestKind> = new Set(["rejected", "not_sent", "not_executed"]);

/** The one check the SDK makes on a body: a JSON object with a string `request` and `state`. */
export function isRecordedRequest(body: unknown): body is Record<string, unknown> & RequestView {
  return isRecord(body) && typeof body.request === "string" && typeof body.state === "string";
}

export function tradeRequestFrom(
  body: Record<string, unknown> & RequestView,
  details: { httpStatus?: number; idempotencyKey?: string } = {},
): TradeRequest {
  const kind = KNOWN_STATES.has(body.state) ? (body.state as RequestState) : "unrecognised";
  const request = {
    kind,
    id: body.request,
    state: body.state,
    sent: body.sent,
    result: body.result ?? null,
    message: body.message,
    error: body.error,
    settlement: body.settlement,
    raw: body,
  } as TradeRequest;
  const realised = realisedFrom(body.realised);
  if (realised !== undefined) request.realised = realised;
  if (details.idempotencyKey !== undefined) request.idempotencyKey = details.idempotencyKey;
  if (details.httpStatus !== undefined) request.httpStatus = details.httpStatus;
  return request;
}

/** A request's `realised`, or undefined when it has none (an object with a string `status`). */
function realisedFrom(value: unknown): RealisedOutcome | undefined {
  if (!isRecord(value) || typeof value.status !== "string") return undefined;
  const kind = REALISED_KINDS.has(value.status) ? (value.status as RealisedKind) : "unrecognised";
  const deals = Array.isArray(value.deals) ? (value.deals as number[]) : [];
  if (kind === "known") {
    // The amounts are taken as the API sends them, as the rest of a recorded request is.
    const { profit, commission, swap, fee, currency } = value as unknown as RealisedKnown;
    return { kind, status: value.status, deals, profit, commission, swap, fee, currency, raw: value };
  }
  return { kind, status: value.status, deals, raw: value };
}

/**
 * Turns an object shaped like a recorded request into a TradeRequest. It has no idempotency key and
 * no HTTP status. Throws a TypeError if the object isn't a recorded request.
 *
 * Use it on the requests in a close-all's or the kill switch's answer (`closed[].request`,
 * `cancellations[].request`, `cancelled[].request`) for the same typed `kind` and `realised`.
 */
export function toTradeRequest(value: unknown): TradeRequest {
  if (!isRecordedRequest(value)) {
    throw new TypeError("Not a recorded request: it needs a string request and a string state");
  }
  return tradeRequestFrom(value);
}

/** The trade server took the request: completed, placed or partial. */
export function isAccepted(request: TradeRequest): boolean {
  return ACCEPTED.has(request.kind);
}

/** Nothing more will happen to the request. */
export function isFinal(request: TradeRequest): boolean {
  return FINAL.has(request.kind);
}

/** Sent, with no outcome yet: pending or unknown. */
export function isOutstanding(request: TradeRequest): boolean {
  return OUTSTANDING.has(request.kind);
}

/** Raised by `throwForState` for a request that was rejected, not sent, or settled as not executed. */
export class TradeNotAccepted extends BrokersocketError {
  readonly request: TradeRequest;

  constructor(request: TradeRequest) {
    super(`Request ${request.id} was not accepted: ${request.state}: ${request.message}`);
    this.request = request;
  }
}

/** Throws TradeNotAccepted for `rejected`, `not_sent` and `not_executed`; returns the request otherwise. */
export function throwForState<T extends TradeRequest>(
  request: T,
): Exclude<T, { kind: "rejected" | "not_sent" | "not_executed" }> {
  if (NOT_ACCEPTED.has(request.kind)) throw new TradeNotAccepted(request);
  return request as Exclude<T, { kind: "rejected" | "not_sent" | "not_executed" }>;
}
