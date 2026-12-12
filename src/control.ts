// The Trade copier and webhook calls: workspace-wide, under /v1/copiers and /v1/webhooks.

import type { CallOptions, CallSpec } from "./client.js";
import type {
  ChangeFollower,
  ChangeWebhook,
  Copier,
  CopierDeleted,
  CopierFollowerRemoved,
  CopierFollowerSymbols,
  CopierList,
  CopierLotPreview,
  CopierSandboxTest,
  CopierSandboxTestResult,
  CopierScorecard,
  CopierScorecardQuery,
  CopierStatus,
  CopyTraceDetail,
  CopyTracePage,
  CopyTracesQuery,
  CreateCopier,
  CreateCopierFollower,
  NewWebhook,
  PreviewCopierQuery,
  PutFollowerSymbols,
  SandboxCopierLaunch,
  UpdateCopier,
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
 * Options the copier and webhook changes take, as their last argument. A change is sent once: it has
 * no idempotency key, so the SDK never sends it again on its own, whatever `maxRetries` says.
 */
export type WriteOptions = Omit<CallOptions, "maxRetries">;

type ControlSend = (spec: CallSpec, options?: CallOptions) => Promise<unknown>;

/** The client's sender, and how long one copier call may take unless the caller says otherwise. */
export interface ControlContext {
  send: ControlSend;
  copierTimeoutMs: number;
}

/**
 * A path segment from an id the caller gave: never empty, and escaped. `.` and `..` are refused:
 * escaping leaves them as they are, and a URL parser would then move the call to another path (a
 * Follower's DELETE onto its copier's).
 */
function segment(name: string, value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  if (value === "." || value === "..") {
    throw new TypeError(`${name} must not be "." or ".."`);
  }
  return encodeURIComponent(value);
}

/** A query string from the fields that are set, in the order given; empty when none is. */
function queryString(query: object | undefined): string {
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
 * symbols, the sandbox) are sent once and never retried: when one fails with no answer, or with a 5xx,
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
    const timeoutMs = options?.timeoutMs ?? this.#context.copierTimeoutMs;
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

  /** Every copier in the workspace, the sandbox copier last. */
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

  /** Makes the workspace's sandbox copier, or answers the one it has (`created: false`). */
  async launchSandbox(options?: WriteOptions): Promise<SandboxCopierLaunch> {
    return this.#write("POST", "/sandbox", undefined, options);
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

  /** Changes a Follower's settings, turns its copying off or on, or resumes it after a pause. */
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

  /** Runs one test on the sandbox copier: a trade on the sandbox Master, or the kill switch. */
  async sandboxTest(id: string, body: CopierSandboxTest, options?: WriteOptions): Promise<CopierSandboxTestResult> {
    return this.#write("POST", `/${segment("The copier id", id)}/sandbox-tests`, body, options);
  }

  /** A page of copy traces, newest first. Pass the page's `next` as `cursor` for the one after it. */
  async traces(id: string, query?: CopyTracesQuery, options?: CallOptions): Promise<CopyTracePage> {
    return this.#read(`/${segment("The copier id", id)}/traces${queryString(query)}`, options);
  }

  /** One copy trace, step by step. */
  async trace(id: string, traceId: string, options?: CallOptions): Promise<CopyTraceDetail> {
    return this.#read(`/${segment("The copier id", id)}/traces/${segment("The trace id", traceId)}`, options);
  }

  /** How the copier did over its last days: delay, fill rate, slippage and the worst daily drawdown. */
  async scorecard(id: string, query?: CopierScorecardQuery, options?: CallOptions): Promise<CopierScorecard> {
    return this.#read(`/${segment("The copier id", id)}/scorecard${queryString(query)}`, options);
  }
}

/** A Follower's path, under /v1/copiers. */
function followerPath(id: string, followerId: string): string {
  return `/${segment("The copier id", id)}/followers/${segment("The follower id", followerId)}`;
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
