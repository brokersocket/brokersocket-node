// The Trade copier, webhook and rules calls: workspace-wide, under /v1/copiers, /v1/webhooks and
// /v1/rules. The Journal's and Hosted EAs' are in journal.ts and hosted-eas.ts.

import type { CallOptions, CallSpec } from "./client.js";
import type {
  ApplyRulePreset,
  ChangeFollower,
  ChangeWebhook,
  CloneRules,
  Copier,
  CopierDeleted,
  CopierFollowerRemoved,
  CopierFollowerSymbols,
  CopierList,
  CopierLotPreview,
  CopierScorecard,
  CopierScorecardQuery,
  CopierStatus,
  CopyTraceDetail,
  CopyTracePage,
  CopyTracesQuery,
  CreateCopier,
  CreateCopierFollower,
  CreateRule,
  LiftRule,
  ListRulesQuery,
  NewWebhook,
  PreviewCopierQuery,
  PreviewRule,
  PutFollowerSymbols,
  RuleDeleted,
  RuleExecutionPage,
  RuleExecutionShown,
  RuleExecutionsQuery,
  RuleLifted,
  RuleList,
  RulePackList,
  RulePreview,
  RuleSaved,
  RuleSavedAll,
  RuleShown,
  RuleStatusList,
  RuleStatusQuery,
  UpdateCopier,
  UpdateRule,
  Webhook,
  WebhookDeleted,
  WebhookDeliveriesQuery,
  WebhookDeliveryDetail,
  WebhookDeliveryPage,
  WebhookList,
  WebhookTestOutcome,
  WebhookTestRequest,
} from "./types.js";

/**
 * Options the copier, webhook, rules, journal and hosted EA changes take, as their last argument. A
 * change is sent once: it has no idempotency key, so the SDK never sends it again on its own, whatever
 * `maxRetries` says.
 */
export type WriteOptions = Omit<CallOptions, "maxRetries">;

type ControlSend = (spec: CallSpec, options?: CallOptions) => Promise<unknown>;

/** The client's sender, and how long one copier, rules or hosted EA call may take unless the caller says otherwise. */
export interface ControlContext {
  send: ControlSend;
  controlTimeoutMs: number;
}

/**
 * A path segment from an id the caller gave: never empty, and escaped. `.` and `..` are refused:
 * escaping leaves them as they are, and a URL parser would then move the call to another path (a
 * Follower's DELETE onto its copier's).
 */
export function segment(name: string, value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  if (value === "." || value === "..") {
    throw new TypeError(`${name} must not be "." or ".."`);
  }
  return encodeURIComponent(value);
}

/** A query string from the fields that are set, in the order given; empty when none is. */
export function queryString(query: object | undefined): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.append(name, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/**
 * The workspace's Trade copiers: `client.copiers`.
 *
 * Reads are retried like any other read. Changes (create, update, delete, the kill switch, followers,
 * symbols) are sent once and never retried: when one fails with no answer, or with a 5xx,
 * it may still have been made, so read the copier back before sending it again.
 */
export class Copiers {
  readonly #context: ControlContext;

  /** Use `client.copiers` rather than this. */
  constructor(context: ControlContext) {
    this.#context = context;
  }

  #call<T>(spec: CallSpec, options: CallOptions | undefined): Promise<T> {
    // A copier call can wait on several engines, for up to 90 seconds at the gateway.
    const timeoutMs = options?.timeoutMs ?? this.#context.controlTimeoutMs;
    return this.#context.send(spec, { ...options, timeoutMs }) as Promise<T>;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#call<T>({ call: "read", method: "GET", path: `/v1/copiers${path}` }, options);
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path: `/v1/copiers${path}` };
    if (body !== undefined) spec.body = body;
    return this.#call<T>(spec, options);
  }

  /** Every copier in the workspace. */
  async list(options?: CallOptions): Promise<CopierList> {
    return this.#read("", options);
  }

  /** A copier, with its Master, Followers and settings. */
  async get(id: string, options?: CallOptions): Promise<Copier> {
    return this.#read(`/${segment("The copier id", id)}`, options);
  }

  /** Makes a copier: a Master account and the Followers that copy it. */
  async create(body: CreateCopier, options?: WriteOptions): Promise<Copier> {
    return this.#write("POST", "", body, options);
  }

  /** Renames, pauses or resumes a copier. */
  async update(id: string, body: UpdateCopier, options?: WriteOptions): Promise<Copier> {
    return this.#write("PATCH", `/${segment("The copier id", id)}`, body, options);
  }

  /** Deletes a copier. Copied positions stay open, and nothing manages them any more. */
  async delete(id: string, options?: WriteOptions): Promise<CopierDeleted> {
    return this.#write("DELETE", `/${segment("The copier id", id)}`, undefined, options);
  }

  /** The lots a Follower would copy for a sizing, from both accounts' balances. Nothing is stored. */
  async preview(query: PreviewCopierQuery, options?: CallOptions): Promise<CopierLotPreview> {
    return this.#read(`/preview${queryString(query)}`, options);
  }

  /**
   * Engages the copier's kill switch: every copied position on every Follower is closed, and new
   * copies are skipped until it is lifted. The Master is not touched.
   */
  async engageKillSwitch(id: string, options?: WriteOptions): Promise<Copier> {
    return this.#write("POST", `/${segment("The copier id", id)}/kill-switch`, undefined, options);
  }

  /** Lifts the copier's kill switch: the Master's next trades copy again. Nothing closed reopens. */
  async liftKillSwitch(id: string, options?: WriteOptions): Promise<Copier> {
    return this.#write("DELETE", `/${segment("The copier id", id)}/kill-switch`, undefined, options);
  }

  /** Adds a Follower to a copier. */
  async addFollower(id: string, body: CreateCopierFollower, options?: WriteOptions): Promise<Copier> {
    return this.#write("POST", `/${segment("The copier id", id)}/followers`, body, options);
  }

  /** Changes a Follower's settings, turns its copying off or on, or resumes it after a `conflict` or `spec_drift` pause. */
  async changeFollower(id: string, followerId: string, body: ChangeFollower, options?: WriteOptions): Promise<Copier> {
    return this.#write("PATCH", followerPath(id, followerId), body, options);
  }

  /** Removes a Follower. Its copied positions stay open, and nothing manages them any more. */
  async removeFollower(id: string, followerId: string, options?: WriteOptions): Promise<CopierFollowerRemoved> {
    return this.#write("DELETE", followerPath(id, followerId), undefined, options);
  }

  /** How the Master's symbols map to the Follower's, read fresh from both hosts. Nothing is stored. */
  async followerSymbols(id: string, followerId: string, options?: CallOptions): Promise<CopierFollowerSymbols> {
    return this.#read(`${followerPath(id, followerId)}/symbols`, options);
  }

  /** Saves your choices for 1 to 500 Master symbols; those left out stay as they are. */
  async putFollowerSymbols(
    id: string,
    followerId: string,
    body: PutFollowerSymbols,
    options?: WriteOptions,
  ): Promise<CopierFollowerSymbols> {
    return this.#write("PUT", `${followerPath(id, followerId)}/symbols`, body, options);
  }

  /** Scans both accounts' symbols again and stores what changed. */
  async rescanFollowerSymbols(id: string, followerId: string, options?: WriteOptions): Promise<CopierFollowerSymbols> {
    return this.#write("POST", `${followerPath(id, followerId)}/symbols/rescan`, undefined, options);
  }

  /** What every host the copier involves holds now: connections, money, positions and copy status. */
  async status(id: string, options?: CallOptions): Promise<CopierStatus> {
    return this.#read(`/${segment("The copier id", id)}/status`, options);
  }

  /** A page of copy traces, newest first. Pass the page's `next` as `cursor` for the one after it. */
  async traces(id: string, query?: CopyTracesQuery, options?: CallOptions): Promise<CopyTracePage> {
    return this.#read(`/${segment("The copier id", id)}/traces${queryString(query)}`, options);
  }

  /** One copy trace, step by step. */
  async trace(id: string, traceId: string, options?: CallOptions): Promise<CopyTraceDetail> {
    return this.#read(`/${segment("The copier id", id)}/traces/${segment("The trace id", traceId)}`, options);
  }

  /** How the copier did over its last days: delay, fill rate and slippage. */
  async scorecard(id: string, query?: CopierScorecardQuery, options?: CallOptions): Promise<CopierScorecard> {
    return this.#read(`/${segment("The copier id", id)}/scorecard${queryString(query)}`, options);
  }
}

/** A Follower's path, under /v1/copiers. */
function followerPath(id: string, followerId: string): string {
  return `/${segment("The copier id", id)}/followers/${segment("The follower id", followerId)}`;
}

/**
 * The workspace's automation rules: `client.rules`.
 *
 * Reads are retried like any other read, and so is `preview`: it is a POST that stores nothing, and
 * it sends its body on every attempt. Changes (create, update, delete, liftLock, applyPreset and
 * clone) are sent once and never retried: when one fails with no answer, or with a 5xx, it may
 * still have been made, so read the rule back before sending it again.
 */
export class Rules {
  readonly #context: ControlContext;

  /** Use `client.rules` rather than this. */
  constructor(context: ControlContext) {
    this.#context = context;
  }

  #call<T>(spec: CallSpec, options: CallOptions | undefined): Promise<T> {
    // A rules call can wait on several engines, for up to 90 seconds at the gateway.
    const timeoutMs = options?.timeoutMs ?? this.#context.controlTimeoutMs;
    return this.#context.send(spec, { ...options, timeoutMs }) as Promise<T>;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#call<T>({ call: "read", method: "GET", path: `/v1/rules${path}` }, options);
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path: `/v1/rules${path}` };
    if (body !== undefined) spec.body = body;
    return this.#call<T>(spec, options);
  }

  /** Every rule of the workspace, oldest first, with its definition, summary and state. */
  async list(query?: ListRulesQuery, options?: CallOptions): Promise<RuleList> {
    return this.#read(queryString(query), options);
  }

  /** Makes a rule on one account. Its definition is checked for its template and against the account's other rules. */
  async create(body: CreateRule, options?: WriteOptions): Promise<RuleSaved> {
    return this.#write("POST", "", body, options);
  }

  /**
   * Checks a definition as saving it would, for its template and against the account's other rules,
   * and says it in words. Nothing is stored. A definition that fails its checks answers 200 with
   * `errors`, by path such as `stages.0.when.value`.
   */
  async preview(body: PreviewRule, options?: CallOptions): Promise<RulePreview> {
    return this.#call<RulePreview>({ call: "read", method: "POST", path: "/v1/rules/preview", body }, options);
  }

  /** How the workspace's rules stand now, per account, from each account's engine. */
  async status(query?: RuleStatusQuery, options?: CallOptions): Promise<RuleStatusList> {
    return this.#read(`/status${queryString(query)}`, options);
  }

  /** One rule of the workspace, with its definition, summary and state. */
  async get(id: string, options?: CallOptions): Promise<RuleShown> {
    return this.#read(`/${segment("The rule id", id)}`, options);
  }

  /** Renames a rule, edits its definition, turns it on or off, or switches its dry run. Its template stays. */
  async update(id: string, body: UpdateRule, options?: WriteOptions): Promise<RuleSaved> {
    return this.#write("PATCH", `/${segment("The rule id", id)}`, body, options);
  }

  /** Deletes a rule. A rule that holds a lock on its account cannot be deleted: lift its lock first. */
  async delete(id: string, options?: WriteOptions): Promise<RuleDeleted> {
    return this.#write("DELETE", `/${segment("The rule id", id)}`, undefined, options);
  }

  /**
   * Lifts the lock this rule holds on its account, on the account's engine first. Send
   * `{ confirm: true }`: trading opens again if no other lock is held. The rule is suspended until
   * its next reset (a session rule until the closed window ends), but a `max_drawdown` rule is never
   * suspended: it restarts from the current equity. When the account's host doesn't answer
   * (`503 host_unavailable`), the lock's state is unknown, so read the rule before trying again.
   */
  async liftLock(id: string, body: LiftRule, options?: WriteOptions): Promise<RuleLifted> {
    return this.#write("POST", `/${segment("The rule id", id)}/lift`, body, options);
  }

  /** The ready-made packs of account rules, with the numbers each takes and the rules it makes. */
  async presets(options?: CallOptions): Promise<RulePackList> {
    return this.#read("/presets", options);
  }

  /** Makes a preset pack's rules on every account named, all or none. `monitor_only` makes each a dry run. */
  async applyPreset(pack: string, body: ApplyRulePreset, options?: WriteOptions): Promise<RuleSavedAll> {
    return this.#write("POST", `/presets/${segment("The pack id", pack)}/apply`, body, options);
  }

  /** Copies rules of the workspace to other accounts, each turned on or paused as it is, all or none. */
  async clone(body: CloneRules, options?: WriteOptions): Promise<RuleSavedAll> {
    return this.#write("POST", "/clone", body, options);
  }

  /** A page of the workspace's Execution log, newest first. Pass the page's `next` as `cursor` for the one after it. */
  async executions(query?: RuleExecutionsQuery, options?: CallOptions): Promise<RuleExecutionPage> {
    return this.#read(`/executions${queryString(query)}`, options);
  }

  /** One execution from the workspace's Execution log, by the `id` the log carries. */
  async execution(id: string, options?: CallOptions): Promise<RuleExecutionShown> {
    return this.#read(`/executions/${segment("The execution id", id)}`, options);
  }
}

/**
 * The workspace's webhooks: `client.webhooks`.
 *
 * Reads are retried like any other read. Changes (create, update, delete, rotate, pause, resume, test,
 * replay, retry) are sent once and never retried: when one fails with no answer, or with a 5xx, it may
 * still have been made, so read the webhook back before sending it again.
 */
export class Webhooks {
  readonly #send: ControlSend;

  /** Use `client.webhooks` rather than this. */
  constructor(context: ControlContext) {
    this.#send = context.send;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#send({ call: "read", method: "GET", path: `/v1/webhooks${path}` }, options) as Promise<T>;
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path: `/v1/webhooks${path}` };
    if (body !== undefined) spec.body = body;
    return this.#send(spec, options) as Promise<T>;
  }

  /** Every webhook in the workspace, oldest first. */
  async list(options?: CallOptions): Promise<WebhookList> {
    return this.#read("", options);
  }

  /** A webhook, with its health and delivery counts. */
  async get(id: string, options?: CallOptions): Promise<Webhook> {
    return this.#read(`/${segment("The webhook id", id)}`, options);
  }

  /** Makes a webhook. Its signing secret is in the dashboard only: the answer has `secret_hint`. */
  async create(body: NewWebhook, options?: WriteOptions): Promise<Webhook> {
    return this.#write("POST", "", body, options);
  }

  /** Changes a webhook's name, URL, events or accounts. */
  async update(id: string, body: ChangeWebhook, options?: WriteOptions): Promise<Webhook> {
    return this.#write("PATCH", `/${segment("The webhook id", id)}`, body, options);
  }

  /** Deletes a webhook, with its deliveries. */
  async delete(id: string, options?: WriteOptions): Promise<WebhookDeleted> {
    return this.#write("DELETE", `/${segment("The webhook id", id)}`, undefined, options);
  }

  /** Makes a new signing secret. The previous one keeps signing for 24 hours. */
  async rotateSecret(id: string, options?: WriteOptions): Promise<Webhook> {
    return this.#write("POST", `/${segment("The webhook id", id)}/rotate`, undefined, options);
  }

  /** Pauses a webhook: deliveries wait for it to resume. */
  async pause(id: string, options?: WriteOptions): Promise<Webhook> {
    return this.#write("POST", `/${segment("The webhook id", id)}/pause`, undefined, options);
  }

  /** Makes a paused webhook active again. */
  async resume(id: string, options?: WriteOptions): Promise<Webhook> {
    return this.#write("POST", `/${segment("The webhook id", id)}/resume`, undefined, options);
  }

  /** Sends a `webhook.test` event now, once, and answers how it went. */
  async test(id: string, body?: WebhookTestRequest, options?: WriteOptions): Promise<WebhookTestOutcome> {
    return this.#write("POST", `/${segment("The webhook id", id)}/test`, body, options);
  }

  /** A page of the webhook's deliveries, newest first. Pass the page's `next` as `before` for the one after it. */
  async deliveries(id: string, query?: WebhookDeliveriesQuery, options?: CallOptions): Promise<WebhookDeliveryPage> {
    return this.#read(`/${segment("The webhook id", id)}/deliveries${queryString(query)}`, options);
  }

  /** One delivery, with its payload and every attempt. */
  async delivery(id: string, deliveryId: string, options?: CallOptions): Promise<WebhookDeliveryDetail> {
    return this.#read(deliveryPath(id, deliveryId), options);
  }

  /** Sends a delivered or failed delivery's event again, as a new delivery. */
  async replayDelivery(id: string, deliveryId: string, options?: WriteOptions): Promise<WebhookDeliveryDetail> {
    return this.#write("POST", `${deliveryPath(id, deliveryId)}/replay`, undefined, options);
  }

  /** Makes a pending or retrying delivery's next attempt now. */
  async retryDelivery(id: string, deliveryId: string, options?: WriteOptions): Promise<WebhookDeliveryDetail> {
    return this.#write("POST", `${deliveryPath(id, deliveryId)}/retry`, undefined, options);
  }
}

/** A delivery's path, under /v1/webhooks. */
function deliveryPath(id: string, deliveryId: string): string {
  return `/${segment("The webhook id", id)}/deliveries/${segment("The delivery id", deliveryId)}`;
}
