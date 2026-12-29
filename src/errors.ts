import type { Blocking, KillSwitchView } from "./types.js";

/** The base of every error this SDK raises itself. */
export class BrokersocketError extends Error {
  /** On every error from a trade call: the key it sent, to retry later with the same one. */
  idempotencyKey?: string;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * The network failed: no usable answer came back. When it failed part way through an answer,
 * `status` is that answer's HTTP status and `raw` the part of its body that arrived; otherwise null.
 */
export class APIConnectionError extends BrokersocketError {
  readonly status: number | null;
  readonly raw: string | null;

  constructor(message: string, options?: ErrorOptions & { status?: number; raw?: string }) {
    super(message, options);
    this.status = options?.status ?? null;
    this.raw = options?.raw ?? null;
  }
}

/** An attempt took longer than its timeout. */
export class APITimeoutError extends APIConnectionError {}

export interface APIErrorFields {
  status: number;
  code: string | null;
  body: unknown;
  raw: string;
  message?: string;
}

/**
 * The API answered with a refusal, or with something that isn't its JSON.
 *
 * `code` is the API's `error` code, or null when the answer had none (such as a 400 with no body,
 * or a page from a proxy). `body` is the parsed JSON, when there was some; `raw` is the body's text.
 */
export class APIError extends BrokersocketError {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;
  readonly raw: string;

  constructor(fields: APIErrorFields) {
    super(fields.message ?? describe(fields));
    this.status = fields.status;
    this.code = fields.code;
    this.body = fields.body;
    this.raw = fields.raw;
  }
}

function describe({ status, code, body }: APIErrorFields): string {
  const apiMessage = isRecord(body) && typeof body.message === "string" ? body.message : undefined;
  const head = code ? `${status} ${code}` : `${status}`;
  return apiMessage ? `${head}: ${apiMessage}` : `${head}: the API's answer had no error message`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 401: the key is missing, wrong, or was rolled, or a compile or upload grant is not genuine
 * (`invalid_grant`) or too old (`expired_grant`: ask for a new one).
 */
export class AuthenticationError extends APIError {}

/**
 * 402 `payment_required`: a hosted EA change on an account whose Hosted EAs are not paid for. Nothing
 * was changed.
 */
export class PaymentRequired extends APIError {}

/**
 * 404: no such account, order, position, request or symbol, or `not_found`: no such copier, webhook,
 * rule, Journal trade, hosted EA, data file or route, or a compiled program's download has expired.
 */
export class NotFound extends APIError {}

/**
 * 400 (with no body, or `invalid_request` when a ticket in the path isn't a whole number), 413
 * `payload_too_large`, or 422 `invalid_request`, `invalid`, `magic_reserved`,
 * `not_supported_on_mt4` or `not_supported_on_ctrader` (an MT4 or cTrader account and something its
 * platform can't do), or `filling_unavailable` (an MT5 order or close without `type_filling` whose symbol
 * can't decide one: name `type_filling`). Nothing was sent or changed.
 *
 * Also what the compile and upload services say about a file: `bad_request`, `too_large`, `bad_source`,
 * `entry_required` or `entry_not_found` (`body.entries` lists the programs to choose from),
 * `compile_timeout`, `file_mismatch`, `bad_name`, `not_a_program`, `dll_import`, `not_text` or `malware`.
 */
export class InvalidRequest extends APIError {
  /**
   * On a 422 `invalid` from a copier, rules, journal or hosted EA call: each field's messages,
   * by the field's path in the request (such as `followers.0.settings.sizing.value` or
   * `stages.0.when.value`). Empty when the refusal names no field.
   */
  readonly fieldErrors: Record<string, string[]>;

  constructor(fields: APIErrorFields) {
    super(fields);
    const errors = isRecord(fields.body) ? fields.body.errors : undefined;
    this.fieldErrors = {};
    if (isRecord(errors)) {
      for (const [path, messages] of Object.entries(errors)) {
        if (Array.isArray(messages)) this.fieldErrors[path] = messages.filter((m) => typeof m === "string");
      }
    }
  }
}

/**
 * 429 `rate_limited`: too many calls for the key or the client's address, or too many reads in
 * progress on the account. Nothing was sent. Reads and keyed trade calls wait `retryAfter` seconds and
 * try again on their own, while retries and time allow; copier, webhook, rules, journal and hosted EA
 * changes never do.
 *
 * Also `busy` from the compile service (429) or the upload service (429 or 503): too many files at once.
 */
export class RateLimited extends APIError {
  /** Seconds to wait before sending again, from the Retry-After header; null when it had none. */
  readonly retryAfter: number | null;

  constructor(fields: APIErrorFields & { retryAfter: number | null }) {
    super(fields);
    this.retryAfter = fields.retryAfter;
  }
}

/**
 * 409 from the copier, webhook, rules, journal or hosted EA API: the change doesn't fit what is there
 * now (`conflict`, such as deleting a rule that holds a lock or lifting one that holds none, editing a
 * Journal trade while Journal is off for its account, `too_many_webhooks`, `endpoint_paused`,
 * `not_retrying`, `not_replayable`). Nothing was changed.
 */
export class Conflict extends APIError {}

/** 422 `range_too_large`: ask for a shorter history range. */
export class RangeTooLarge extends APIError {}

/** 409 `symbol_busy`: an earlier request on the symbol has no outcome yet. Nothing was sent. */
export class SymbolBusy extends APIError {
  /** The requests it waited for, with their states. */
  readonly blocking: Blocking[];
  /** Seconds to wait before sending again, or null when a blocking request is `unknown`. */
  readonly retryAfter: number | null;

  constructor(fields: APIErrorFields & { retryAfter: number | null }) {
    super(fields);
    const blocking = isRecord(fields.body) ? fields.body.blocking : undefined;
    this.blocking = Array.isArray(blocking) ? (blocking as Blocking[]) : [];
    this.retryAfter = fields.retryAfter;
  }
}

/**
 * 423 `kill_switch_engaged`: new orders and changes to pending orders are refused until it is
 * lifted. When an automation rule engaged it, the message names the rule and when it lifts. Nothing
 * was sent.
 */
export class KillSwitchEngaged extends APIError {}

/**
 * 423 `rule_blocked`: an automation rule on the account limits how much it may take on and this
 * order would go past it. The message names the rule and its limit. Closing positions, canceling
 * orders and setting stops still work. Nothing was sent.
 */
export class RuleBlocked extends APIError {}

/**
 * 403 `read_only`: the account is logged in with its investor (read-only) password, or is a cTrader
 * account connected with read-only access, so it can't trade. From trade calls, close-all and
 * engaging the kill switch. Nothing was sent, and the call is never retried. Change the account's
 * password to its trading (master) password, or connect its cTrader ID again with trading access,
 * to trade. Reads still work.
 */
export class ReadOnlyAccount extends APIError {}

/** 423 `billing_hold`: the account is close-only until the workspace's payment goes through. */
export class BillingHold extends APIError {}

/**
 * 503 `account_not_connected`, `bridge_outdated` or `account_restarting`.
 *
 * On engaging the kill switch, `killSwitch` is the switch's view: it is engaged all the same.
 */
export class AccountUnavailable extends APIError {
  readonly killSwitch: KillSwitchView | null;

  constructor(fields: APIErrorFields) {
    super(fields);
    const view = isRecord(fields.body) ? fields.body.kill_switch : undefined;
    this.killSwitch = isRecord(view) ? (view as KillSwitchView) : null;
  }
}

/** 503 `engine_busy`: the account's host had too many calls in flight. Nothing was done. */
export class EngineBusy extends APIError {}

/**
 * 503 `engine_unavailable` or 504 `engine_timeout` on a call that is safe to repeat, or 503
 * `host_unavailable`, `control_unavailable` or `not_ready` from the copier, webhook, rules, journal and
 * hosted EA API, or 503 `compiler_unavailable` or `scanner_unavailable` when source can't be compiled or
 * files can't be scanned right now, or 503 `hosted_ea_not_stopped` from engaging an account's kill
 * switch: the switch is engaged and blocks new orders, but the Hosted EAs couldn't be stopped, so
 * they may still trade and nothing was canceled or closed. The switch's view is in `body.kill_switch`;
 * engage it again shortly to stop them and close what is open.
 *
 * A change that got `host_unavailable` or `control_unavailable` may still have been made: read it back
 * before sending it again.
 */
export class Unavailable extends APIError {}

/** 504 `terminal_timeout`: the account's terminal did not answer within 5 seconds. */
export class TerminalTimeout extends APIError {}

/** 503 `terminal_error`, `bad_command` or `symbol_too_large`. */
export class TerminalError extends APIError {}

/** 503 `no_price`: the terminal has no price for the symbol yet. */
export class NoPrice extends APIError {}

/** 503 `history_syncing`: the terminal is still loading the symbol's history. Ask again after `Retry-After`. */
export class HistorySyncing extends APIError {}

export interface OutcomeUnknownFields {
  idempotencyKey: string;
  cause: BrokersocketError;
  /** The message, when the keyed call is not a trade. */
  message?: string;
}

/**
 * A keyed call may have reached the host, and no answer settled whether it was applied.
 *
 * A trade may or may not have been sent, or an account request may or may not have been kept. Call
 * again with the same `idempotencyKey` (a trade returns the recorded request, or sends the trade if it
 * never arrived; connecting an account returns the account or connects it), or read positions and
 * history, or list accounts, first. `cause` is the last error the call saw.
 */
export class OutcomeUnknown extends BrokersocketError {
  declare idempotencyKey: string;
  declare readonly cause: BrokersocketError;
  /** The HTTP status of the last answer, or null when the last attempt got none. */
  readonly status: number | null;
  /** The body of the last answer, as text, or null when the last attempt got none. */
  readonly raw: string | null;

  constructor({ idempotencyKey, cause, message }: OutcomeUnknownFields) {
    super(
      message ??
        `The trade may have been sent: retry with the same idempotency key, or check positions and history (${cause.message})`,
      { cause },
    );
    this.idempotencyKey = idempotencyKey;
    const answered = cause instanceof APIError || cause instanceof APIConnectionError;
    this.status = answered ? cause.status : null;
    this.raw = answered ? cause.raw : null;
  }
}
