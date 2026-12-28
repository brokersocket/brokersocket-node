// The Partner API client: a partner's own accounts, broker servers, capacity and webhooks, at
// partners.brokersocket.com with a partner key (bsp_...).

import type { FetchLike } from "./attempt.js";
import { queryString, segment, type WriteOptions } from "./control.js";
import { BrokersocketError } from "./errors.js";
import type {
  PartnerAccount,
  PartnerAccountCreate,
  PartnerAccountDeleted,
  PartnerAccountList,
  PartnerAccountsQuery,
  PartnerAccountUpdate,
  PartnerCapacity,
  PartnerDeliveriesQuery,
  PartnerDeliveryDetail,
  PartnerDeliveryPage,
  PartnerPlatform,
  PartnerServerCheck,
  PartnerServerList,
  PartnerServersQuery,
  PartnerWebhook,
  PartnerWebhookCreate,
  PartnerWebhookDeleted,
  PartnerWebhookList,
  PartnerWebhookUpdate,
  PartnerWebhookWithSecret,
} from "./partner-types.js";
import {
  type CallOptions,
  type CallSpec,
  type Clock,
  checkPartnerKey,
  environmentKey,
  realClock,
  refuseBrowser,
  runtimeName,
  Sender,
  type TradeCallOptions,
} from "./sender.js";
import { VERSION } from "./version.js";

export const DEFAULT_PARTNER_BASE_URL = "https://partners.brokersocket.com";

/** Options for `BrokersocketPartners`. */
export interface PartnerClientOptions {
  /** Your organization's partner API key (`bsp_...`). Defaults to the BROKERSOCKET_PARTNER_KEY environment variable. */
  apiKey?: string;
  /** Defaults to https://partners.brokersocket.com. */
  baseUrl?: string;
  /** How long one attempt may take. Defaults to 40000 (the API itself waits up to 30 s). */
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
  /** Defaults to the real clock. */
  clock?: Clock;
  /** A random number from 0 (included) to 1 (excluded), for the jitter between retries. */
  random?: () => number;
}

type PartnerSend = (spec: CallSpec, options?: CallOptions) => Promise<unknown>;

interface PartnerContext {
  send: PartnerSend;
}

/**
 * The Partner API client, with a partner organization's provisioning key (`bsp_...`), never a
 * workspace API key. Connect and manage accounts on `accounts`, look up broker servers on `brokers`,
 * read capacity on `capacity`, and manage endpoints on `webhooks`.
 *
 * ```ts
 * const partners = new BrokersocketPartners() // reads BROKERSOCKET_PARTNER_KEY
 * const account = await partners.accounts.create({ ... }, { idempotencyKey: "connect-1" })
 * console.log(await partners.accounts.list({ external_user_id: account.external_user_id }))
 * ```
 */
export class BrokersocketPartners {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryDeadlineMs: number;
  /** The organization's accounts. */
  readonly accounts: PartnerAccounts;
  /** Broker server search and checks. */
  readonly brokers: PartnerBrokers;
  /** The organization's webhooks. */
  readonly webhooks: PartnerWebhooks;
  // Private fields stay out of console.log and util.inspect, so the key is never printed.
  readonly #sender: Sender;

  constructor(options: PartnerClientOptions = {}) {
    refuseBrowser("BrokersocketPartners");
    const apiKey = options.apiKey ?? environmentKey("BROKERSOCKET_PARTNER_KEY");
    if (!apiKey) {
      throw new BrokersocketError(
        "No partner key: pass apiKey, or set the BROKERSOCKET_PARTNER_KEY environment variable.",
      );
    }
    // Checked here so that a malformed key never reaches fetch, whose header errors quote the value.
    if (typeof apiKey !== "string" || !/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new BrokersocketError(
        "The partner key isn't valid: it has spaces, line breaks or other characters a key never has.",
      );
    }
    this.baseUrl = (options.baseUrl ?? DEFAULT_PARTNER_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 40_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryDeadlineMs = options.retryDeadlineMs ?? 60_000;
    const transport = {
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      runtimeFetch: options.fetch === undefined,
    };
    const clock = options.clock ?? realClock;
    const random = options.random ?? Math.random;
    this.#sender = new Sender({
      apiKey,
      baseUrl: this.baseUrl,
      userAgent: `brokersocket-node/${VERSION} ${runtimeName()}`,
      transport,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      retryDeadlineMs: this.retryDeadlineMs,
      clock,
      random,
      keyFor: checkPartnerKey,
      unknownMessage: (cause) =>
        `The account request may have been received: retry with the same idempotency key, or list accounts (${cause.message})`,
    });
    const context: PartnerContext = {
      send: (spec, callOptions) => this.#sender.send(spec, callOptions),
    };
    this.accounts = new PartnerAccounts(context);
    this.brokers = new PartnerBrokers(context);
    this.webhooks = new PartnerWebhooks(context);
  }

  /** How many accounts the organization can still connect, and its environments. */
  async capacity(options?: CallOptions): Promise<PartnerCapacity> {
    return this.#sender.send(
      { call: "read", method: "GET", path: "/v1/capacity" },
      options,
    ) as Promise<PartnerCapacity>;
  }
}

/**
 * The organization's accounts: `partners.accounts`.
 *
 * Reads are retried like any other read. `create` needs an `Idempotency-Key` and is safely retried
 * with the same one; every other change is sent once and never retried, so after a failed change
 * read the account before sending it again.
 */
export class PartnerAccounts {
  readonly #send: PartnerSend;

  /** Use `partners.accounts` rather than this. */
  constructor(context: PartnerContext) {
    this.#send = context.send;
  }

  #path(id: string): string {
    return `/v1/accounts/${segment("The account id", id)}`;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#send({ call: "read", method: "GET", path }, options) as Promise<T>;
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path };
    if (body !== undefined) spec.body = body;
    return this.#send(spec, options) as Promise<T>;
  }

  /**
   * Connects an account. Needs an `Idempotency-Key` (a UUID is made when none is given), and the
   * same key is sent on every retry. The answer is the account, usually `starting`.
   */
  async create(body: PartnerAccountCreate, options?: TradeCallOptions): Promise<PartnerAccount> {
    return this.#send(
      { call: "trade", method: "POST", path: "/v1/accounts", body, successJson: true },
      options,
    ) as Promise<PartnerAccount>;
  }

  /** One page of the organization's accounts, newest first. */
  async list(query?: PartnerAccountsQuery, options?: CallOptions): Promise<PartnerAccountList> {
    return this.#read(`/v1/accounts${queryString(query)}`, options);
  }

  /** One account, by its id. */
  async get(id: string, options?: CallOptions): Promise<PartnerAccount> {
    return this.#read(this.#path(id), options);
  }

  /**
   * Changes an account's label, external account id or external user id. A field left out keeps its
   * value; null clears `label` or `external_account_id`.
   */
  async update(id: string, body: PartnerAccountUpdate, options?: WriteOptions): Promise<PartnerAccount> {
    return this.#write("PATCH", this.#path(id), body, options);
  }

  /** Changes the account's password and logs it in again. */
  async updateCredentials(id: string, password: string, options?: WriteOptions): Promise<PartnerAccount> {
    return this.#write("PUT", `${this.#path(id)}/credentials`, { password }, options);
  }

  /** Starts a stopped account. */
  async start(id: string, options?: WriteOptions): Promise<PartnerAccount> {
    return this.#write("POST", `${this.#path(id)}/start`, undefined, options);
  }

  /** Stops an account. It keeps its slot and its password. */
  async stop(id: string, options?: WriteOptions): Promise<PartnerAccount> {
    return this.#write("POST", `${this.#path(id)}/stop`, undefined, options);
  }

  /** Restarts a running account. */
  async restart(id: string, options?: WriteOptions): Promise<PartnerAccount> {
    return this.#write("POST", `${this.#path(id)}/restart`, undefined, options);
  }

  /** Deletes an account: `deleted` once its slot is free, or `deleting` while the server finishes. */
  async delete(id: string, options?: WriteOptions): Promise<PartnerAccountDeleted> {
    return this.#write("DELETE", this.#path(id), undefined, options);
  }
}

/** Broker server lookup: `partners.brokers`. Both calls are reads, retried like any other read. */
export class PartnerBrokers {
  readonly #send: PartnerSend;

  /** Use `partners.brokers` rather than this. */
  constructor(context: PartnerContext) {
    this.#send = context.send;
  }

  #platform(platform: PartnerPlatform): PartnerPlatform {
    if (platform !== "mt5" && platform !== "mt4") {
      throw new TypeError('platform must be "mt5" or "mt4"');
    }
    return platform;
  }

  /** The catalogued broker servers whose name or company holds `q`. */
  async servers(
    platform: PartnerPlatform,
    query?: PartnerServersQuery,
    options?: CallOptions,
  ): Promise<PartnerServerList> {
    const kind = this.#platform(platform);
    return this.#send(
      { call: "read", method: "GET", path: `/v1/brokers/${kind}/servers${queryString(query)}` },
      options,
    ) as Promise<PartnerServerList>;
  }

  /** Asks MetaQuotes whether it lists the server name. Nothing changes. */
  async checkServer(platform: PartnerPlatform, server: string, options?: CallOptions): Promise<PartnerServerCheck> {
    const kind = this.#platform(platform);
    return this.#send(
      { call: "read", method: "POST", path: `/v1/brokers/${kind}/servers/check`, body: { server } },
      options,
    ) as Promise<PartnerServerCheck>;
  }
}

/**
 * The organization's webhooks: `partners.webhooks`.
 *
 * Reads are retried like any other read. Changes (create, update, delete, rotate, pause, resume, test
 * and replay) are sent once and never retried: when one fails with no answer or with a 5xx, it may
 * still have been made, so list the endpoints or read the delivery before sending it again.
 */
export class PartnerWebhooks {
  readonly #send: PartnerSend;

  /** Use `partners.webhooks` rather than this. */
  constructor(context: PartnerContext) {
    this.#send = context.send;
  }

  #path(id: string): string {
    return `/v1/webhooks/${segment("The webhook id", id)}`;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#send({ call: "read", method: "GET", path }, options) as Promise<T>;
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path };
    if (body !== undefined) spec.body = body;
    return this.#send(spec, options) as Promise<T>;
  }

  /** Every endpoint of the organization. */
  async list(options?: CallOptions): Promise<PartnerWebhookList> {
    return this.#read("/v1/webhooks", options);
  }

  /** Makes an endpoint. Its signing secret is in the answer, and is never answered again. */
  async create(body: PartnerWebhookCreate, options?: WriteOptions): Promise<PartnerWebhookWithSecret> {
    return this.#write("POST", "/v1/webhooks", body, options);
  }

  /** One endpoint, by its id. */
  async get(id: string, options?: CallOptions): Promise<PartnerWebhook> {
    return this.#read(this.#path(id), options);
  }

  /** Changes an endpoint's name, URL or events. A field left out keeps its value. */
  async update(id: string, body: PartnerWebhookUpdate, options?: WriteOptions): Promise<PartnerWebhook> {
    return this.#write("PATCH", this.#path(id), body, options);
  }

  /** Deletes an endpoint and its deliveries. */
  async delete(id: string, options?: WriteOptions): Promise<PartnerWebhookDeleted> {
    return this.#write("DELETE", this.#path(id), undefined, options);
  }

  /** Makes a new signing secret; the old one signs for 24 hours more. */
  async rotate(id: string, options?: WriteOptions): Promise<PartnerWebhookWithSecret> {
    return this.#write("POST", `${this.#path(id)}/rotate`, undefined, options);
  }

  /** Pauses an endpoint: new events aren't kept for it until it resumes. */
  async pause(id: string, options?: WriteOptions): Promise<PartnerWebhook> {
    return this.#write("POST", `${this.#path(id)}/pause`, undefined, options);
  }

  /** Makes a paused or auto-paused endpoint active again. */
  async resume(id: string, options?: WriteOptions): Promise<PartnerWebhook> {
    return this.#write("POST", `${this.#path(id)}/resume`, undefined, options);
  }

  /** Sends a `webhook.test` event once and answers the delivery. */
  async test(id: string, options?: WriteOptions): Promise<PartnerDeliveryDetail> {
    return this.#write("POST", `${this.#path(id)}/test`, undefined, options);
  }

  /** A page of the endpoint's deliveries, newest first. */
  async deliveries(id: string, query?: PartnerDeliveriesQuery, options?: CallOptions): Promise<PartnerDeliveryPage> {
    return this.#read(`${this.#path(id)}/deliveries${queryString(query)}`, options);
  }

  /** One delivery, with its payload and attempts. */
  async delivery(id: string, deliveryId: string, options?: CallOptions): Promise<PartnerDeliveryDetail> {
    return this.#read(this.#deliveryPath(id, deliveryId), options);
  }

  /** Sends a delivered or failed delivery's event again as a new delivery. */
  async replay(id: string, deliveryId: string, options?: WriteOptions): Promise<PartnerDeliveryDetail> {
    return this.#write("POST", `${this.#deliveryPath(id, deliveryId)}/replay`, undefined, options);
  }

  #deliveryPath(id: string, deliveryId: string): string {
    return `${this.#path(id)}/deliveries/${segment("The delivery id", deliveryId)}`;
  }
}
