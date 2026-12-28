// Named types for the Partner API. The Partner API is not in the workspace API document, so these
// are written by hand. Their names start with Partner so they never clash with the workspace types.

/** The platforms a partner can connect an account on. */
export type PartnerPlatform = "mt5" | "mt4";

/** An account's platform in answers; a platform added later is still a valid answer. */
export type PartnerAccountPlatform = PartnerPlatform | (string & {});

/** The state of a partner account. */
export type PartnerAccountStatus =
  | "starting"
  | "connected"
  | "disconnected"
  | "auth_failed"
  | "stopped"
  | "error"
  | "deleting";

/** Why a partner account in `error` needs attention. */
export type PartnerAccountStatusReason =
  | "credentials_required"
  | "server_not_found"
  | "login_unknown"
  | "refused"
  | "broker_refused"
  | "unsupported"
  | "unknown_status";

/** Why an account can't trade, or null while it can or nothing is known yet. */
export type PartnerTradeDisabledReason = "read_only" | "broker_disabled";

/** An account as the Partner API answers it. */
export interface PartnerAccount {
  account_id: string;
  platform: PartnerAccountPlatform;
  region: string;
  server: string;
  login: string;
  external_user_id: string;
  external_account_id: string | null;
  label: string | null;
  status: PartnerAccountStatus | (string & {});
  status_reason: PartnerAccountStatusReason | (string & {}) | null;
  status_detail: string | null;
  read_only: boolean | null;
  trade_allowed: boolean | null;
  trade_disabled_reason: PartnerTradeDisabledReason | (string & {}) | null;
  last_heartbeat_at: string | null;
  created_at: string;
  updated_at: string;
}

/** One page of accounts, newest first. */
export interface PartnerAccountList {
  accounts: PartnerAccount[];
  next_cursor: string | null;
}

/** The answer to deleting an account: done, or the server is still removing it. */
export interface PartnerAccountDeleted {
  account_id: string;
  status: "deleted" | "deleting";
}

/** The MT login credentials for an account. */
export interface PartnerCredentials {
  type: "mt_password";
  server: string;
  login: string;
  /** The trading (master) or investor (read-only) password. */
  password: string;
}

/** The body of `accounts.create`. */
export interface PartnerAccountCreate {
  platform: PartnerPlatform;
  external_user_id: string;
  external_account_id?: string | null;
  label?: string | null;
  credentials: PartnerCredentials;
}

/**
 * The body of `accounts.update`: a field left out keeps its value, and null clears `label` and
 * `external_account_id`. `external_user_id` can't be cleared.
 */
export interface PartnerAccountUpdate {
  label?: string | null;
  external_account_id?: string | null;
  external_user_id?: string;
}

/** The filters of `accounts.list`. */
export interface PartnerAccountsQuery {
  external_user_id?: string;
  external_account_id?: string;
  status?: PartnerAccountStatus;
  read_only?: boolean;
  /** 1 to 100 accounts a page; 50 by default. */
  limit?: number;
  cursor?: string;
}

/** A broker server in the catalogue. */
export interface PartnerServer {
  server: string;
  company: string | null;
}

/** The answer to `brokers.servers`. */
export interface PartnerServerList {
  servers: PartnerServer[];
}

/** The answer to `brokers.checkServer`; `available` is null when MetaQuotes could not be asked. */
export interface PartnerServerCheck {
  server: string;
  available: boolean | null;
  suggestions: string[];
}

/** The filters of `brokers.servers`. */
export interface PartnerServersQuery {
  /** Part of a server's or company's name. */
  q?: string;
  /** 1 to 50 servers; 20 by default. */
  limit?: number;
}

/** An environment's status. */
export type PartnerEnvironmentStatus = "requested" | "provisioning" | "active";

/** One of an organization's environments, with how many accounts it holds. */
export interface PartnerCapacityEnvironment {
  region: string;
  status: PartnerEnvironmentStatus | (string & {});
  accounts: number;
}

/** The answer to `capacity()`. */
export interface PartnerCapacity {
  committed_slots: number;
  slots_used: number;
  slots_available: number;
  environments: PartnerCapacityEnvironment[];
}

/** The events a partner webhook can subscribe to, in catalog order. */
export type PartnerEventType =
  | "account.connected"
  | "account.status"
  | "account.disconnected"
  | "account.reconnected"
  | "account.deleted"
  | "history.ready"
  | "deal.created"
  | "request.settled"
  | "order.closed"
  | "kill_switch.engaged"
  | "kill_switch.lifted"
  | "partner.slots_low";

/** A webhook subscription entry: an event, or `*` for every event including later ones. */
export type PartnerWebhookEvent = PartnerEventType | "*";

/** A webhook endpoint's status. */
export type PartnerWebhookStatus = "active" | "paused" | "auto_paused";

/** A webhook endpoint as the Partner API answers it. */
export interface PartnerWebhook {
  id: string;
  name: string;
  url: string;
  events: (PartnerWebhookEvent | (string & {}))[];
  status: PartnerWebhookStatus | (string & {});
  secret_hint: string;
  previous_secret_expires_at: string | null;
  last_failure: string | null;
  created_at: string;
}

/** A webhook endpoint with its signing secret. Only create and rotate return `secret`. */
export interface PartnerWebhookWithSecret extends PartnerWebhook {
  secret: string;
}

/** The answer to `webhooks.list`. */
export interface PartnerWebhookList {
  webhooks: PartnerWebhook[];
}

/** The answer to `webhooks.delete`. */
export interface PartnerWebhookDeleted {
  id: string;
  status: "deleted";
}

/** The body of `webhooks.create`. */
export interface PartnerWebhookCreate {
  name: string;
  url: string;
  events: PartnerWebhookEvent[];
}

/** The body of `webhooks.update`: a field left out keeps its value. */
export interface PartnerWebhookUpdate {
  name?: string;
  url?: string;
  events?: PartnerWebhookEvent[];
}

/** A delivery's state. */
export type PartnerDeliveryState = "pending" | "retrying" | "delivered" | "failed";

/** One event sent to one endpoint, as a list shows it. */
export interface PartnerDelivery {
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: PartnerEventType | "webhook.test" | (string & {});
  account_id: string | null;
  external_user_id: string | null;
  state: PartnerDeliveryState | (string & {});
  http_status: number | null;
  error: string | null;
  latency_ms: number | null;
  at: string;
  test: boolean;
  replay_of: string | null;
  next_attempt_at: string | null;
}

/** One attempt to deliver an event. */
export interface PartnerDeliveryAttempt {
  number: number;
  at: string;
  status: number | null;
  error: string | null;
  latency_ms: number;
  /** The first 2 KB of your server's answer. */
  response_body: string;
}

/** One delivery with its payload and every attempt, newest first. */
export interface PartnerDeliveryDetail extends PartnerDelivery {
  payload: PartnerEvent;
  attempts: PartnerDeliveryAttempt[];
}

/** One page of deliveries, newest first. */
export interface PartnerDeliveryPage {
  deliveries: PartnerDelivery[];
  next_cursor: string | null;
}

/** The filters of `webhooks.deliveries`. */
export interface PartnerDeliveriesQuery {
  state?: PartnerDeliveryState;
  event_type?: PartnerEventType | "webhook.test" | (string & {});
  account_id?: string;
  /** 1 to 100 deliveries a page; 50 by default. */
  limit?: number;
  cursor?: string;
}

/** The account an event is about, as it was when the event was written. */
export interface PartnerEventAccount {
  account_id: string;
  external_user_id: string;
  external_account_id: string | null;
  platform: PartnerAccountPlatform;
  region: string;
  server: string;
  login: string;
}

export interface PartnerAccountConnectedData {
  read_only: boolean | null;
  trade_allowed: boolean | null;
  trade_disabled_reason: PartnerTradeDisabledReason | (string & {}) | null;
  generation: number;
}

export interface PartnerAccountStatusData {
  status: PartnerAccountStatus | (string & {});
  reason: PartnerAccountStatusReason | (string & {}) | null;
  detail: string | null;
  read_only: boolean | null;
  trade_allowed: boolean | null;
  trade_disabled_reason: PartnerTradeDisabledReason | (string & {}) | null;
}

export interface PartnerAccountConnectionData {
  since: string;
  until: string | null;
  reason: string | null;
}

export interface PartnerAccountDeletedData {
  status: "deleted";
}

export interface PartnerHistoryReadyData {
  from: string;
  to: string;
}

export interface PartnerDealCreatedData {
  deal: number;
  order: number;
  position: number;
  symbol: string;
  type: string;
  entry: string;
  reason: string;
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  currency: string;
  magic: number;
  comment: string | null;
  time: string;
}

/** A settled trade request's final state. */
export type PartnerRequestSettledState = "done" | "refused" | "executed" | "not_executed";

export interface PartnerRequestSettledData {
  request: string;
  action: string;
  order_type: string | null;
  symbol: string;
  volume: number | null;
  price: number | null;
  sl: number | null;
  tp: number | null;
  state: PartnerRequestSettledState | (string & {});
  retcode: number | null;
  comment: string | null;
  order: number;
  position: number;
  deals: number[];
  mechanism: string;
  created_at: string;
  answered_at: string | null;
}

export interface PartnerOrderClosedData {
  order: number;
  state: string;
  volume_current: number;
}

export interface PartnerKillSwitchData {
  engagement: string;
  engaged_at: string | null;
}

export interface PartnerSlotsLowData {
  threshold: number;
  committed_slots: number;
  slots_used: number;
}

export interface PartnerTestEventData {
  message: string;
}

interface PartnerEventBase<Type extends string, Data> {
  id: string;
  type: Type;
  created_at: string;
  account: PartnerEventAccount | null;
  data: Data;
}

/** A partner webhook's event envelope, narrowed by `type`. */
export type PartnerEvent =
  | PartnerEventBase<"account.connected", PartnerAccountConnectedData>
  | PartnerEventBase<"account.status", PartnerAccountStatusData>
  | PartnerEventBase<"account.disconnected", PartnerAccountConnectionData>
  | PartnerEventBase<"account.reconnected", PartnerAccountConnectionData>
  | PartnerEventBase<"account.deleted", PartnerAccountDeletedData>
  | PartnerEventBase<"history.ready", PartnerHistoryReadyData>
  | PartnerEventBase<"deal.created", PartnerDealCreatedData>
  | PartnerEventBase<"request.settled", PartnerRequestSettledData>
  | PartnerEventBase<"order.closed", PartnerOrderClosedData>
  | PartnerEventBase<"kill_switch.engaged", PartnerKillSwitchData>
  | PartnerEventBase<"kill_switch.lifted", PartnerKillSwitchData>
  | PartnerEventBase<"partner.slots_low", PartnerSlotsLowData>
  | PartnerEventBase<"webhook.test", PartnerTestEventData>;
