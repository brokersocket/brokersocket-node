// What a call does with each error code the API has. Every code in the document has a row: the
// types and the contract tests fail when the document gains a code these tables don't cover.

import {
  AccountUnavailable,
  APIError,
  type APIErrorFields,
  AuthenticationError,
  BillingHold,
  Conflict,
  EngineBusy,
  HistorySyncing,
  InvalidRequest,
  KillSwitchEngaged,
  NoPrice,
  NotFound,
  PaymentRequired,
  RangeTooLarge,
  RateLimited,
  ReadOnlyAccount,
  RuleBlocked,
  SymbolBusy,
  TerminalError,
  TerminalTimeout,
  Unavailable,
} from "./errors.js";
import type { ControlErrorCode, ErrorCode, OperationId } from "./generated/tables.js";

/**
 * - `stop`: raise the error (or OutcomeUnknown, once a trade call may have been sent).
 * - `retry`: try again with the same key.
 * - `retry_once`: try again, but only once per call.
 * - `retry_after`: try again only when the answer has a Retry-After header.
 * - `maybe_sent`: the call may have reached the host; try again with the same key.
 * - `recorded`: the answer is a recorded request, returned as a result. Without the request in its
 *   body it is malformed, and counts as maybe sent.
 */
export type Step = "stop" | "retry" | "retry_once" | "retry_after" | "maybe_sent" | "recorded";

export type ErrorClass = new (fields: APIErrorFields & { retryAfter: number | null }) => APIError;

export interface CodePolicy {
  /** The error raised for this code on a call that is safe to repeat. */
  error: ErrorClass;
  /** The error raised for this code on a trade call, when it differs. */
  tradeError?: ErrorClass;
  /** On keyed trade calls. */
  trade: Step;
  /**
   * On reads, check and the kill switch. Copier, webhook, rules, journal and hosted EA changes use it
   * too, but never retry: a `retry` there raises the error instead (see core.ts).
   */
  safe: Step;
}

// On a trade call, a code the call's operation doesn't document is read as an unknown code, keeping
// its error class: nothing in the document says that answer recorded nothing (see core.ts).
export const CODE_POLICIES: Record<ErrorCode, CodePolicy> = {
  missing_api_key: { error: AuthenticationError, trade: "stop", safe: "stop" },
  invalid_api_key: { error: AuthenticationError, trade: "stop", safe: "stop" },
  no_such_account: { error: NotFound, trade: "stop", safe: "stop" },
  no_such_order: { error: NotFound, trade: "stop", safe: "stop" },
  no_such_position: { error: NotFound, trade: "stop", safe: "stop" },
  no_such_request: { error: NotFound, trade: "stop", safe: "stop" },
  no_such_symbol: { error: NotFound, trade: "stop", safe: "stop" },
  invalid_request: { error: InvalidRequest, trade: "stop", safe: "stop" },
  // Refused before anything was sent.
  unsupported_media_type: { error: InvalidRequest, trade: "stop", safe: "stop" },
  idempotency_key_reused: { error: InvalidRequest, trade: "stop", safe: "stop" },
  history_limit: { error: InvalidRequest, trade: "stop", safe: "stop" },
  magic_reserved: { error: InvalidRequest, trade: "stop", safe: "stop" },
  // An MT4 account and an MT5-only request (an order check, a stop-limit order, a day expiry), or a
  // cTrader account and something cTrader has no way to send (an order check, a close-by). Both are
  // refused before a request is recorded.
  not_supported_on_mt4: { error: InvalidRequest, trade: "stop", safe: "stop" },
  not_supported_on_ctrader: { error: InvalidRequest, trade: "stop", safe: "stop" },
  // An MT5 order or close without type_filling whose symbol can't decide one (its details unreadable,
  // or a market order or close under market execution allowing neither fok nor ioc). Refused before
  // anything was sent.
  filling_unavailable: { error: InvalidRequest, trade: "stop", safe: "stop" },
  range_too_large: { error: RangeTooLarge, trade: "stop", safe: "stop" },
  trade_rejected: { error: APIError, trade: "recorded", safe: "stop" },
  not_executed: { error: APIError, trade: "recorded", safe: "stop" },
  not_sent: { error: APIError, trade: "recorded", safe: "stop" },
  symbol_busy: { error: SymbolBusy, trade: "retry_after", safe: "stop" },
  kill_switch_engaged: { error: KillSwitchEngaged, trade: "stop", safe: "stop" },
  rule_blocked: { error: RuleBlocked, trade: "stop", safe: "stop" },
  read_only: { error: ReadOnlyAccount, trade: "stop", safe: "stop" },
  billing_hold: { error: BillingHold, trade: "stop", safe: "stop" },
  // Refused before anything reached the account (the gateway's rate, or the account's reads in
  // progress), so the same key is safe to send again once Retry-After has passed.
  rate_limited: { error: RateLimited, trade: "retry_after", safe: "retry_after" },
  account_not_connected: { error: AccountUnavailable, trade: "stop", safe: "stop" },
  bridge_outdated: { error: AccountUnavailable, trade: "stop", safe: "stop" },
  account_restarting: { error: AccountUnavailable, trade: "stop", safe: "stop" },
  // Only from engaging the kill switch: the account's Hosted EAs couldn't be stopped, so the switch is
  // engaged and blocks new orders, but they may still trade and nothing was canceled or closed. Not
  // AccountUnavailable: the view is in the error's body.
  hosted_ea_not_stopped: { error: Unavailable, trade: "maybe_sent", safe: "retry" },
  // The terminal's refusals, which the document lists for reads and for the symbol read an MT5 order
  // or close without type_filling makes (a trade the terminal refuses comes back as a not_sent
  // request). The trade column applies only to an operation that documents the code: on any other
  // trade call, a code it doesn't document is read as an unknown one (core.ts), as are the symbol
  // read's codes on an order or close that names its mode (SYMBOL_READ_CODES).
  bad_command: { error: TerminalError, trade: "stop", safe: "stop" },
  // The terminal is still downloading the symbol's history: ask again after Retry-After.
  history_syncing: { error: HistorySyncing, trade: "stop", safe: "retry_after" },
  terminal_error: { error: TerminalError, trade: "retry_once", safe: "retry_once" },
  symbol_too_large: { error: TerminalError, trade: "stop", safe: "stop" },
  symbol_unavailable: { error: TerminalError, trade: "stop", safe: "stop" },
  no_price: { error: NoPrice, trade: "stop", safe: "stop" },
  // Refused by the host before it ran anything.
  engine_busy: { error: EngineBusy, trade: "retry", safe: "retry" },
  // The call may have reached the host before the answer was lost.
  engine_unavailable: { error: Unavailable, tradeError: APIError, trade: "maybe_sent", safe: "retry" },
  engine_timeout: { error: Unavailable, tradeError: APIError, trade: "maybe_sent", safe: "retry" },
  // Only from the fresh read a trade makes before recording anything, checked against the key again.
  terminal_timeout: { error: TerminalTimeout, trade: "retry", safe: "retry" },
};

/**
 * The copier, webhook, rules, journal and hosted EA API's own codes, and the gateway's in front of
 * it. The codes it shares with the account calls (a missing key, a rate limit, `invalid_request`) use
 * the rows above.
 */
export const CONTROL_CODE_POLICIES: Record<Exclude<ControlErrorCode, ErrorCode>, CodePolicy> = {
  not_found: { error: NotFound, trade: "stop", safe: "stop" },
  invalid: { error: InvalidRequest, trade: "stop", safe: "stop" },
  payload_too_large: { error: InvalidRequest, trade: "stop", safe: "stop" },
  conflict: { error: Conflict, trade: "stop", safe: "stop" },
  too_many_webhooks: { error: Conflict, trade: "stop", safe: "stop" },
  endpoint_paused: { error: Conflict, trade: "stop", safe: "stop" },
  not_retrying: { error: Conflict, trade: "stop", safe: "stop" },
  not_replayable: { error: Conflict, trade: "stop", safe: "stop" },
  // A hosted EA change on an account whose Hosted EAs are not paid for: refused before any change.
  payment_required: { error: PaymentRequired, trade: "stop", safe: "stop" },
  // From asking for a compile grant, and from the compile service itself.
  compiler_unavailable: { error: Unavailable, trade: "stop", safe: "retry" },
  // A copier's Master or Follower host, or a rule's or a hosted EA's account host, didn't answer.
  host_unavailable: { error: Unavailable, trade: "stop", safe: "retry" },
  // The gateway hasn't loaded its routing table: refused before anything was sent.
  not_ready: { error: Unavailable, trade: "retry", safe: "retry" },
  // The gateway lost the control plane's answer: the call may have reached it.
  control_unavailable: { error: Unavailable, tradeError: APIError, trade: "maybe_sent", safe: "retry" },
};

/**
 * Every error code the Partner API answers with. The codes it shares with the account and workspace
 * calls (a key, a rate limit, `invalid_request`, `not_found` and the like) use the rows above, so
 * their behavior there is unchanged.
 */
export type PartnerErrorCode =
  | "invalid_api_key"
  | "organization_suspended"
  | "slots_exhausted"
  | "payment_required"
  | "account_not_found"
  | "webhook_not_found"
  | "delivery_not_found"
  | "not_found"
  | "method_not_allowed"
  | "idempotency_conflict"
  | "account_exists"
  | "account_conflict"
  | "external_account_id_taken"
  | "no_active_environment"
  | "account_deleting"
  | "account_not_running"
  | "account_busy"
  | "credentials_required"
  | "endpoint_limit"
  | "endpoint_paused"
  | "not_replayable"
  | "idempotency_key_required"
  | "payload_too_large"
  | "invalid_request"
  | "unknown_field"
  | "unsupported_platform"
  | "unsupported_credentials"
  | "server_not_found"
  | "account_rejected"
  | "rate_limited"
  | "login_throttled"
  | "replay_limit"
  | "environment_full"
  | "environment_unavailable"
  | "server_check_unavailable"
  | "outcome_unknown"
  | "internal_error";

/**
 * The Partner API's own codes. On `accounts.create` (a keyed call) `environment_unavailable` and
 * `server_check_unavailable` kept nothing, so the same key is sent again; `internal_error` and
 * `outcome_unknown` may have kept the account, so an exhausted call ends as OutcomeUnknown. Every
 * other partner change is a `write`, which never retries. `login_throttled`, `replay_limit` and
 * `environment_full` are never retried.
 */
export const PARTNER_CODE_POLICIES: Record<Exclude<PartnerErrorCode, ErrorCode | ControlErrorCode>, CodePolicy> = {
  organization_suspended: { error: APIError, trade: "stop", safe: "stop" },
  slots_exhausted: { error: PaymentRequired, trade: "stop", safe: "stop" },
  account_not_found: { error: NotFound, trade: "stop", safe: "stop" },
  webhook_not_found: { error: NotFound, trade: "stop", safe: "stop" },
  delivery_not_found: { error: NotFound, trade: "stop", safe: "stop" },
  method_not_allowed: { error: APIError, trade: "stop", safe: "stop" },
  idempotency_conflict: { error: Conflict, trade: "stop", safe: "stop" },
  account_exists: { error: Conflict, trade: "stop", safe: "stop" },
  account_conflict: { error: Conflict, trade: "stop", safe: "stop" },
  external_account_id_taken: { error: Conflict, trade: "stop", safe: "stop" },
  no_active_environment: { error: Conflict, trade: "stop", safe: "stop" },
  account_deleting: { error: Conflict, trade: "stop", safe: "stop" },
  account_not_running: { error: Conflict, trade: "stop", safe: "stop" },
  account_busy: { error: Conflict, trade: "stop", safe: "stop" },
  credentials_required: { error: Conflict, trade: "stop", safe: "stop" },
  endpoint_limit: { error: Conflict, trade: "stop", safe: "stop" },
  idempotency_key_required: { error: InvalidRequest, trade: "stop", safe: "stop" },
  unknown_field: { error: InvalidRequest, trade: "stop", safe: "stop" },
  unsupported_platform: { error: InvalidRequest, trade: "stop", safe: "stop" },
  unsupported_credentials: { error: InvalidRequest, trade: "stop", safe: "stop" },
  server_not_found: { error: InvalidRequest, trade: "stop", safe: "stop" },
  account_rejected: { error: InvalidRequest, trade: "stop", safe: "stop" },
  login_throttled: { error: RateLimited, trade: "stop", safe: "stop" },
  replay_limit: { error: RateLimited, trade: "stop", safe: "stop" },
  // Every environment is at capacity: nothing was saved, and sending again won't help.
  environment_full: { error: Unavailable, trade: "stop", safe: "stop" },
  // The server did not take the change and kept nothing, so the same key is sent again.
  environment_unavailable: { error: Unavailable, trade: "retry", safe: "retry" },
  server_check_unavailable: { error: Unavailable, trade: "retry", safe: "retry" },
  // The server did not say whether it made the change: it may have been applied.
  outcome_unknown: { error: Unavailable, trade: "maybe_sent", safe: "retry" },
  // The call may have kept the account before the answer was lost.
  internal_error: { error: APIError, trade: "maybe_sent", safe: "retry" },
};

/**
 * The compile and upload services' own codes. The API document doesn't list them; their
 * `compiler_unavailable` and `not_found` use the rows above.
 */
const SERVICE_CODE_POLICIES: Readonly<Record<string, CodePolicy>> = {
  invalid_grant: { error: AuthenticationError, trade: "stop", safe: "stop" },
  expired_grant: { error: AuthenticationError, trade: "stop", safe: "stop" },
  // 429 for too many at once; the upload service's 503 when it has no room.
  busy: { error: RateLimited, trade: "stop", safe: "retry_after" },
  scanner_unavailable: { error: Unavailable, trade: "stop", safe: "retry" },
  bad_request: { error: InvalidRequest, trade: "stop", safe: "stop" },
  too_large: { error: InvalidRequest, trade: "stop", safe: "stop" },
  bad_source: { error: InvalidRequest, trade: "stop", safe: "stop" },
  entry_required: { error: InvalidRequest, trade: "stop", safe: "stop" },
  entry_not_found: { error: InvalidRequest, trade: "stop", safe: "stop" },
  compile_timeout: { error: InvalidRequest, trade: "stop", safe: "stop" },
  file_mismatch: { error: InvalidRequest, trade: "stop", safe: "stop" },
  bad_name: { error: InvalidRequest, trade: "stop", safe: "stop" },
  not_a_program: { error: InvalidRequest, trade: "stop", safe: "stop" },
  dll_import: { error: InvalidRequest, trade: "stop", safe: "stop" },
  not_text: { error: InvalidRequest, trade: "stop", safe: "stop" },
  malware: { error: InvalidRequest, trade: "stop", safe: "stop" },
};

/**
 * The terminal's refusals that come from the symbol read picking a filling mode for an MT5 order or
 * close without `type_filling`: refused before anything was recorded. A call that names its mode
 * reads no symbol, so on it these are read as unknown codes (maybe sent), as the document says
 * nothing else they could mean. A close reads the account to find its position whatever the mode, so
 * its `terminal_timeout` is a refusal before sending either way. The same key is safe to send again.
 */
export const SYMBOL_READ_CODES = {
  place_order: ["terminal_error", "terminal_timeout"],
  close_position: ["terminal_error"],
} as const satisfies Partial<Record<OperationId, readonly ErrorCode[]>>;

/** A code the SDK doesn't know: a 5xx may have reached the host, a 4xx was refused. */
export function unknownCodePolicy(status: number): CodePolicy {
  return status >= 500
    ? { error: APIError, trade: "maybe_sent", safe: "retry" }
    : { error: APIError, trade: "stop", safe: "stop" };
}

export function policyFor(code: string, status: number): CodePolicy {
  if (Object.hasOwn(CODE_POLICIES, code)) return CODE_POLICIES[code as ErrorCode];
  if (Object.hasOwn(CONTROL_CODE_POLICIES, code)) {
    return CONTROL_CODE_POLICIES[code as keyof typeof CONTROL_CODE_POLICIES];
  }
  if (Object.hasOwn(PARTNER_CODE_POLICIES, code)) {
    return PARTNER_CODE_POLICIES[code as keyof typeof PARTNER_CODE_POLICIES];
  }
  const service = Object.hasOwn(SERVICE_CODE_POLICIES, code) ? SERVICE_CODE_POLICIES[code] : undefined;
  return service ?? unknownCodePolicy(status);
}
