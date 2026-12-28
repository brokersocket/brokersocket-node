// The Partner API client: every method's verb, path, query, body and headers; the key and base URL;
// create's retries with one key and its OutcomeUnknown; changes sent once; and the partner errors.

import { inspect } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  AuthenticationError,
  BrokersocketError,
  BrokersocketPartners,
  Conflict,
  InvalidRequest,
  NotFound,
  OutcomeUnknown,
  type PartnerAccount,
  type PartnerAccountCreate,
  type PartnerClientOptions,
  type PartnerWebhookCreate,
  PaymentRequired,
  RateLimited,
  Unavailable,
} from "../src/index.js";
import { CODE_POLICIES, CONTROL_CODE_POLICIES, PARTNER_CODE_POLICIES } from "../src/policy.js";
import { API_KEY, FakeClock, hangUntilAborted, PARTNER_KEY, type Scripted, ScriptedFetch } from "./support/fakes.js";

const BASE = "https://partners.brokersocket.com";
const ACCOUNT_ID = "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f";
const WEBHOOK_ID = "wh_01j7k3m9qf2v8s5t6x4b0c1d2e";
const DELIVERY_ID = "wdl_01j7k3m9qf2v8s5t6x4b0c1d2e";
const PASSWORD = "the password your user gave you";

const ACCOUNT: PartnerAccount = {
  account_id: ACCOUNT_ID,
  platform: "mt5",
  region: "london",
  server: "Broker-Live",
  login: "510293",
  external_user_id: "usr_9481a",
  external_account_id: "acct_4421",
  label: "Primary Live",
  status: "connected",
  status_reason: null,
  status_detail: null,
  read_only: false,
  trade_allowed: true,
  trade_disabled_reason: null,
  last_heartbeat_at: "2026-12-27T21:59:19.977Z",
  created_at: "2026-12-27T21:50:02.114Z",
  updated_at: "2026-12-27T21:50:09.870Z",
};

const CREATE_BODY: PartnerAccountCreate = {
  platform: "mt5",
  external_user_id: "usr_9481a",
  external_account_id: "acct_4421",
  label: "Primary Live",
  credentials: { type: "mt_password", server: "Broker-Live", login: "510293", password: PASSWORD },
};

const NEW_WEBHOOK: PartnerWebhookCreate = {
  name: "Production",
  url: "https://example.com/hooks/brokersocket",
  events: ["account.connected", "deal.created"],
};

const ok = (body: unknown, status = 200): Scripted => ({ answer: { respond: { status, body } } });

const refusal = (status: number, error: string, headers?: Record<string, string>): Scripted => ({
  answer: { respond: { status, body: { error, message: "..." }, ...(headers ? { headers } : {}) } },
});

function make(script: Scripted[], options: Partial<PartnerClientOptions> = {}) {
  const clock = new FakeClock();
  const fake = new ScriptedFetch(script, clock);
  const made = new BrokersocketPartners({
    apiKey: PARTNER_KEY,
    fetch: fake.fetch,
    clock,
    random: () => 0.5,
    ...options,
  });
  return { client: made, fake, clock };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("constructing the partner client", () => {
  test("reads the key from BROKERSOCKET_PARTNER_KEY", async () => {
    vi.stubEnv("BROKERSOCKET_PARTNER_KEY", PARTNER_KEY);
    const fake = new ScriptedFetch([ok({})]);
    const client = new BrokersocketPartners({ fetch: fake.fetch });
    expect(client.baseUrl).toBe(BASE);
    expect(client.timeoutMs).toBe(40_000);
    expect(client.maxRetries).toBe(2);
    expect(client.retryDeadlineMs).toBe(60_000);
    await client.capacity();
    expect(fake.sent[0]?.headers.authorization).toBe(`Bearer ${PARTNER_KEY}`);
  });

  test("never reads BROKERSOCKET_API_KEY", () => {
    vi.stubEnv("BROKERSOCKET_API_KEY", API_KEY);
    vi.stubEnv("BROKERSOCKET_PARTNER_KEY", "");
    expect(() => new BrokersocketPartners()).toThrow(BrokersocketError);
  });

  test("refuses to start without a key", () => {
    vi.stubEnv("BROKERSOCKET_PARTNER_KEY", "");
    expect(() => new BrokersocketPartners()).toThrow(/partner key/i);
  });

  test("refuses to run in a browser, and says why", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {});
    expect(() => new BrokersocketPartners({ apiKey: PARTNER_KEY })).toThrow(/browser.*cross-origin/);
  });

  test.each([
    ["a line break", `${PARTNER_KEY}\nX-Other: 1`],
    ["a space", `${PARTNER_KEY} `],
  ])("refuses a key with %s, without showing it", (_label, key) => {
    const error = (() => {
      try {
        new BrokersocketPartners({ apiKey: key });
      } catch (e) {
        return e as Error;
      }
    })();
    expect(error).toBeInstanceOf(BrokersocketError);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain(key);
  });

  test("never shows the key when the client or a group is printed", () => {
    const client = new BrokersocketPartners({ apiKey: PARTNER_KEY });
    expect(inspect(client, { showHidden: true, depth: 5 })).not.toContain(PARTNER_KEY);
    expect(JSON.stringify(client)).not.toContain(PARTNER_KEY);
    expect(inspect(client.accounts, { showHidden: true, depth: 5 })).not.toContain(PARTNER_KEY);
    expect(inspect(client.webhooks, { showHidden: true, depth: 5 })).not.toContain(PARTNER_KEY);
  });

  test("a base URL may end in a slash, and the key, User-Agent and JSON headers are sent", async () => {
    const { client, fake } = make([ok({})], { baseUrl: "http://localhost:8787/" });
    await client.accounts.list();
    const sent = fake.sent[0];
    expect(sent?.url).toBe("http://localhost:8787/v1/accounts");
    const headers = sent?.headers ?? {};
    expect(headers.authorization).toBe(`Bearer ${PARTNER_KEY}`);
    expect(headers["user-agent"]).toMatch(/^brokersocket-node\/\d+\.\d+\.\d+ (node|bun|deno)\/\d/);
    expect(headers.accept).toBe("application/json");
    expect(headers["idempotency-key"]).toBeUndefined();
  });

  test("an attempt waits up to 40 s by default", async () => {
    vi.useFakeTimers();
    const fake = new ScriptedFetch([{ answer: hangUntilAborted }]);
    const client = new BrokersocketPartners({ apiKey: PARTNER_KEY, fetch: fake.fetch, maxRetries: 0 });
    let settled: unknown;
    const pending = client.accounts.get(ACCOUNT_ID).catch((e) => {
      settled = e;
    });
    await vi.advanceTimersByTimeAsync(39_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    await pending;
    expect(settled).toBeInstanceOf(APITimeoutError);
    expect((settled as APITimeoutError).message).toBe("No answer within 40 s");
  });
});

interface PartnerMethod {
  call: (client: BrokersocketPartners) => Promise<unknown>;
  method: string;
  path: string;
  query?: string;
  body?: unknown;
  keyed?: boolean;
}

const ACCOUNTS_QUERY =
  "?external_user_id=usr_9481a&external_account_id=acct_4421&status=connected&read_only=false&limit=100&cursor=acc_1";

const METHODS: Record<string, PartnerMethod> = {
  create_account: {
    call: (p) => p.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }),
    method: "POST",
    path: "/v1/accounts",
    body: CREATE_BODY,
    keyed: true,
  },
  list_accounts: {
    call: (p) =>
      p.accounts.list({
        external_user_id: "usr_9481a",
        external_account_id: "acct_4421",
        status: "connected",
        read_only: false,
        limit: 100,
        cursor: "acc_1",
      }),
    method: "GET",
    path: "/v1/accounts",
    query: ACCOUNTS_QUERY,
  },
  get_account: { call: (p) => p.accounts.get(ACCOUNT_ID), method: "GET", path: `/v1/accounts/${ACCOUNT_ID}` },
  update_account: {
    call: (p) => p.accounts.update(ACCOUNT_ID, { label: "Renamed" }),
    method: "PATCH",
    path: `/v1/accounts/${ACCOUNT_ID}`,
    body: { label: "Renamed" },
  },
  update_credentials: {
    call: (p) => p.accounts.updateCredentials(ACCOUNT_ID, "new password"),
    method: "PUT",
    path: `/v1/accounts/${ACCOUNT_ID}/credentials`,
    body: { password: "new password" },
  },
  start_account: {
    call: (p) => p.accounts.start(ACCOUNT_ID),
    method: "POST",
    path: `/v1/accounts/${ACCOUNT_ID}/start`,
  },
  stop_account: {
    call: (p) => p.accounts.stop(ACCOUNT_ID),
    method: "POST",
    path: `/v1/accounts/${ACCOUNT_ID}/stop`,
  },
  restart_account: {
    call: (p) => p.accounts.restart(ACCOUNT_ID),
    method: "POST",
    path: `/v1/accounts/${ACCOUNT_ID}/restart`,
  },
  delete_account: {
    call: (p) => p.accounts.delete(ACCOUNT_ID),
    method: "DELETE",
    path: `/v1/accounts/${ACCOUNT_ID}`,
  },
  servers_mt5: {
    call: (p) => p.brokers.servers("mt5", { q: "ICMarketsSC", limit: 2 }),
    method: "GET",
    path: "/v1/brokers/mt5/servers",
    query: "?q=ICMarketsSC&limit=2",
  },
  servers_mt4: {
    call: (p) => p.brokers.servers("mt4"),
    method: "GET",
    path: "/v1/brokers/mt4/servers",
  },
  check_server_mt5: {
    call: (p) => p.brokers.checkServer("mt5", "Broker-Live"),
    method: "POST",
    path: "/v1/brokers/mt5/servers/check",
    body: { server: "Broker-Live" },
  },
  check_server_mt4: {
    call: (p) => p.brokers.checkServer("mt4", "Broker-Live"),
    method: "POST",
    path: "/v1/brokers/mt4/servers/check",
    body: { server: "Broker-Live" },
  },
  capacity: { call: (p) => p.capacity(), method: "GET", path: "/v1/capacity" },
  list_webhooks: { call: (p) => p.webhooks.list(), method: "GET", path: "/v1/webhooks" },
  create_webhook: {
    call: (p) => p.webhooks.create(NEW_WEBHOOK),
    method: "POST",
    path: "/v1/webhooks",
    body: NEW_WEBHOOK,
  },
  get_webhook: { call: (p) => p.webhooks.get(WEBHOOK_ID), method: "GET", path: `/v1/webhooks/${WEBHOOK_ID}` },
  update_webhook: {
    call: (p) => p.webhooks.update(WEBHOOK_ID, { name: "Renamed" }),
    method: "PATCH",
    path: `/v1/webhooks/${WEBHOOK_ID}`,
    body: { name: "Renamed" },
  },
  delete_webhook: {
    call: (p) => p.webhooks.delete(WEBHOOK_ID),
    method: "DELETE",
    path: `/v1/webhooks/${WEBHOOK_ID}`,
  },
  rotate_webhook: {
    call: (p) => p.webhooks.rotate(WEBHOOK_ID),
    method: "POST",
    path: `/v1/webhooks/${WEBHOOK_ID}/rotate`,
  },
  pause_webhook: {
    call: (p) => p.webhooks.pause(WEBHOOK_ID),
    method: "POST",
    path: `/v1/webhooks/${WEBHOOK_ID}/pause`,
  },
  resume_webhook: {
    call: (p) => p.webhooks.resume(WEBHOOK_ID),
    method: "POST",
    path: `/v1/webhooks/${WEBHOOK_ID}/resume`,
  },
  test_webhook: {
    call: (p) => p.webhooks.test(WEBHOOK_ID),
    method: "POST",
    path: `/v1/webhooks/${WEBHOOK_ID}/test`,
  },
  webhook_deliveries: {
    call: (p) =>
      p.webhooks.deliveries(WEBHOOK_ID, {
        state: "failed",
        event_type: "deal.created",
        account_id: ACCOUNT_ID,
        limit: 10,
        cursor: "wdl_0",
      }),
    method: "GET",
    path: `/v1/webhooks/${WEBHOOK_ID}/deliveries`,
    query: `?state=failed&event_type=deal.created&account_id=${ACCOUNT_ID}&limit=10&cursor=wdl_0`,
  },
  webhook_delivery: {
    call: (p) => p.webhooks.delivery(WEBHOOK_ID, DELIVERY_ID),
    method: "GET",
    path: `/v1/webhooks/${WEBHOOK_ID}/deliveries/${DELIVERY_ID}`,
  },
  replay_webhook_delivery: {
    call: (p) => p.webhooks.replay(WEBHOOK_ID, DELIVERY_ID),
    method: "POST",
    path: `/v1/webhooks/${WEBHOOK_ID}/deliveries/${DELIVERY_ID}/replay`,
  },
};

describe("every partner method sends its call and returns the answer as it is", () => {
  for (const [name, method] of Object.entries(METHODS)) {
    test(name, async () => {
      const answer = { ok: true };
      const { client, fake } = make([ok(answer)]);
      await expect(method.call(client)).resolves.toEqual(answer);
      const sent = fake.sent[0];
      expect(fake.sent).toHaveLength(1);
      expect(sent?.method).toBe(method.method);
      expect(sent?.url).toBe(`${BASE}${method.path}${method.query ?? ""}`);
      expect(sent?.headers.authorization).toBe(`Bearer ${PARTNER_KEY}`);
      expect(sent?.headers["idempotency-key"] !== undefined).toBe(method.keyed ?? false);
      if (method.keyed) expect(sent?.headers["idempotency-key"]).toBe("connect-1");
      if (method.body !== undefined) {
        expect(JSON.parse(sent?.body ?? "")).toEqual(method.body);
        expect(sent?.headers["content-type"]).toBe("application/json");
      } else {
        expect(sent?.body).toBeUndefined();
        expect(sent?.headers["content-type"]).toBeUndefined();
      }
    });
  }

  test("a query with nothing set sends no query string", async () => {
    const { client, fake } = make([ok({}), ok({}), ok({}), ok({}), ok({}), ok({})]);
    await client.accounts.list();
    await client.accounts.list({});
    await client.brokers.servers("mt5");
    await client.webhooks.deliveries(WEBHOOK_ID);
    await client.webhooks.deliveries(WEBHOOK_ID, {});
    await client.capacity();
    expect(fake.sent.map((s) => s.url)).toEqual([
      `${BASE}/v1/accounts`,
      `${BASE}/v1/accounts`,
      `${BASE}/v1/brokers/mt5/servers`,
      `${BASE}/v1/webhooks/${WEBHOOK_ID}/deliveries`,
      `${BASE}/v1/webhooks/${WEBHOOK_ID}/deliveries`,
      `${BASE}/v1/capacity`,
    ]);
  });
});

describe("PATCH keeps omitted fields out and sends null as null", () => {
  test("an account's label and external account id clear with null, and omitted fields are absent", async () => {
    const { client, fake } = make([ok(ACCOUNT), ok(ACCOUNT), ok(ACCOUNT)]);
    await client.accounts.update(ACCOUNT_ID, { label: null, external_account_id: null });
    await client.accounts.update(ACCOUNT_ID, { external_user_id: "usr_2" });
    await client.accounts.update(ACCOUNT_ID, {});
    const first = JSON.parse(fake.sent[0]?.body ?? "{}");
    expect(first).toEqual({ label: null, external_account_id: null });
    expect(Object.keys(first)).toEqual(["label", "external_account_id"]);
    expect(JSON.parse(fake.sent[1]?.body ?? "{}")).toEqual({ external_user_id: "usr_2" });
    expect(JSON.parse(fake.sent[2]?.body ?? "null")).toEqual({});
  });

  test("a webhook update sends only the fields given", async () => {
    const { client, fake } = make([ok({})]);
    await client.webhooks.update(WEBHOOK_ID, { url: "https://example.com/new" });
    expect(JSON.parse(fake.sent[0]?.body ?? "null")).toEqual({ url: "https://example.com/new" });
  });
});

const CREATED = { ...ACCOUNT, status: "starting" } as const;

describe("accounts.create retries with the same key", () => {
  const retried: Array<[string, Scripted]> = [
    ["the connection never opened", { answer: { fail: "connect" } }],
    ["the answer was lost after sending", { answer: { fail: "after_write" } }],
    ["500 internal_error", refusal(500, "internal_error")],
    ["an unknown 5xx", refusal(503, "a_code_added_later")],
    ["503 environment_unavailable", refusal(503, "environment_unavailable")],
    ["503 server_check_unavailable", refusal(503, "server_check_unavailable")],
    ["503 outcome_unknown", refusal(503, "outcome_unknown")],
    ["429 rate_limited", refusal(429, "rate_limited", { "retry-after": "2" })],
  ];

  for (const [label, failure] of retried) {
    test(`${label}, then the account`, async () => {
      const { client, fake, clock } = make([failure, ok(CREATED, 202)], { maxRetries: 1 });
      await expect(client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" })).resolves.toEqual(CREATED);
      expect(fake.sent).toHaveLength(2);
      for (const sent of fake.sent) {
        expect(sent.method).toBe("POST");
        expect(sent.url).toBe(`${BASE}/v1/accounts`);
        expect(sent.body).toBe(fake.sent[0]?.body);
        expect(sent.headers["idempotency-key"]).toBe("connect-1");
      }
      expect(clock.sleeps).toHaveLength(1);
      if (label === "429 rate_limited") expect(clock.sleeps).toEqual([2000]);
    });
  }

  test("makes one UUID for every attempt when no key is given", async () => {
    const { client, fake } = make([{ answer: { fail: "after_write" } }, ok(CREATED, 202)]);
    await expect(client.accounts.create(CREATE_BODY)).resolves.toEqual(CREATED);
    const keys = fake.sent.map((sent) => sent.headers["idempotency-key"]);
    expect(fake.sent).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  test("accepts 1 to 255 printable ASCII keys, including an hk: prefix and spaces inside", async () => {
    const longKey = "a".repeat(255);
    const { client, fake } = make([ok(CREATED, 202), ok(CREATED, 202), ok(CREATED, 202)]);
    await client.accounts.create(CREATE_BODY, { idempotencyKey: longKey });
    await client.accounts.create(CREATE_BODY, { idempotencyKey: "hk:partner-key" });
    await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect 1" });
    expect(fake.sent.map((sent) => sent.headers["idempotency-key"])).toEqual([longKey, "hk:partner-key", "connect 1"]);
  });

  test.each([
    ["empty", ""],
    ["too long", "a".repeat(256)],
    ["a line break", "connect\n1"],
    ["a tab", "connect\t1"],
    ["non-ASCII", "connect-é"],
    ["starts with a space", " connect-1"],
    ["ends with a space", "connect-1 "],
  ])("refuses a key that is %s before sending", async (_label, key) => {
    const { client, fake } = make([ok(CREATED, 202)]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: key }).catch((e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe(
      "idempotencyKey must be 1 to 255 printable ASCII characters, with no space at either end",
    );
    expect(fake.sent).toHaveLength(0);
  });
});

describe("accounts.create ends as OutcomeUnknown when an attempt may have sent", () => {
  test("a lost answer every time: OutcomeUnknown with the key, cause and account wording", async () => {
    const lost: Scripted = { answer: { fail: "after_write" } };
    const { client, fake } = make([lost, lost, lost]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("connect-1");
    expect(error.cause).toBeInstanceOf(APIConnectionError);
    expect(error.status).toBeNull();
    expect(error.raw).toBeNull();
    expect(error.message).toMatch(/account request/);
    expect(error.message).not.toMatch(/trade|positions|history/);
    expect(fake.sent).toHaveLength(3);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain(PARTNER_KEY);
  });

  test("500 internal_error every time: OutcomeUnknown with the last answer", async () => {
    const { client } = make([
      refusal(500, "internal_error"),
      refusal(500, "internal_error"),
      refusal(500, "internal_error"),
    ]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(APIError);
    expect(error.cause.code).toBe("internal_error");
    expect(error.status).toBe(500);
    expect(error.raw).toBe('{"error":"internal_error","message":"..."}');
  });

  test("a lost answer then a refusal is still OutcomeUnknown", async () => {
    const { client, fake } = make([{ answer: { fail: "after_write" } }, refusal(409, "account_exists")], {
      maxRetries: 1,
    });
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.cause).toBeInstanceOf(Conflict);
    expect(fake.sent).toHaveLength(2);
  });

  test("environment_unavailable every time ends with Unavailable and the key", async () => {
    const failure = refusal(503, "environment_unavailable");
    const { client, fake } = make([failure, failure, failure]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(Unavailable);
    expect(error).not.toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("connect-1");
    expect(fake.sent).toHaveLength(3);
  });
});

describe("accounts.create refusals are sent once", () => {
  const refused: Array<[string, number, string, new (...args: never[]) => Error]> = [
    ["slots_exhausted", 402, "slots_exhausted", PaymentRequired],
    ["payment_required", 402, "payment_required", PaymentRequired],
    ["idempotency_conflict", 409, "idempotency_conflict", Conflict],
    ["account_exists", 409, "account_exists", Conflict],
    ["account_conflict", 409, "account_conflict", Conflict],
    ["external_account_id_taken", 409, "external_account_id_taken", Conflict],
    ["environment_full", 503, "environment_full", Unavailable],
    ["login_throttled", 429, "login_throttled", RateLimited],
    ["server_not_found", 422, "server_not_found", InvalidRequest],
    ["unsupported_platform", 422, "unsupported_platform", InvalidRequest],
    ["unsupported_credentials", 422, "unsupported_credentials", InvalidRequest],
    ["account_rejected", 422, "account_rejected", InvalidRequest],
  ];

  for (const [name, status, code, errorClass] of refused) {
    test(`${name} is raised at once with the key`, async () => {
      const { client, fake, clock } = make([refusal(status, code), ok(CREATED, 202)], { maxRetries: 5 });
      const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
      expect(error).toBeInstanceOf(errorClass);
      expect(error).not.toBeInstanceOf(OutcomeUnknown);
      expect(error.idempotencyKey).toBe("connect-1");
      expect(error.code).toBe(code);
      expect(fake.sent).toHaveLength(1);
      expect(clock.sleeps).toEqual([]);
    });
  }

  test("a throttled login keeps its Retry-After", async () => {
    const { client } = make([refusal(429, "login_throttled", { "retry-after": "60" })]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBe(60);
  });

  test("account_exists keeps the account_id in the error body", async () => {
    const body = { error: "account_exists", message: "...", account_id: ACCOUNT_ID };
    const { client } = make([{ answer: { respond: { status: 409, body } } }]);
    const error = await client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(Conflict);
    expect(error.body).toEqual(body);
  });
});

describe("changes are sent once, whatever retries allow", () => {
  const writes: Record<string, (client: BrokersocketPartners) => Promise<unknown>> = {
    "accounts.update": (p) => p.accounts.update(ACCOUNT_ID, { label: "Renamed" }),
    "accounts.updateCredentials": (p) => p.accounts.updateCredentials(ACCOUNT_ID, "new password"),
    "accounts.start": (p) => p.accounts.start(ACCOUNT_ID),
    "accounts.stop": (p) => p.accounts.stop(ACCOUNT_ID),
    "accounts.restart": (p) => p.accounts.restart(ACCOUNT_ID),
    "accounts.delete": (p) => p.accounts.delete(ACCOUNT_ID),
    "webhooks.create": (p) => p.webhooks.create(NEW_WEBHOOK),
    "webhooks.update": (p) => p.webhooks.update(WEBHOOK_ID, { name: "Renamed" }),
    "webhooks.delete": (p) => p.webhooks.delete(WEBHOOK_ID),
    "webhooks.rotate": (p) => p.webhooks.rotate(WEBHOOK_ID),
    "webhooks.pause": (p) => p.webhooks.pause(WEBHOOK_ID),
    "webhooks.resume": (p) => p.webhooks.resume(WEBHOOK_ID),
    "webhooks.test": (p) => p.webhooks.test(WEBHOOK_ID),
    "webhooks.replay": (p) => p.webhooks.replay(WEBHOOK_ID, DELIVERY_ID),
  };
  const failures: Array<[string, Scripted, new (...args: never[]) => Error]> = [
    ["the connection never opened", { answer: { fail: "connect" } }, APIConnectionError],
    ["the answer was lost after sending", { answer: { fail: "after_write" } }, APIConnectionError],
    ["503 environment_unavailable", refusal(503, "environment_unavailable"), Unavailable],
    ["503 outcome_unknown", refusal(503, "outcome_unknown"), Unavailable],
    ["429 rate_limited with Retry-After", refusal(429, "rate_limited", { "retry-after": "1" }), RateLimited],
    ["429 login_throttled", refusal(429, "login_throttled", { "retry-after": "1" }), RateLimited],
    ["a 502 page from a proxy", { answer: { respond: { status: 502, text: "<html>Bad gateway</html>" } } }, APIError],
    ["a 200 that isn't JSON", { answer: { respond: { status: 200, text: "ok" } } }, APIError],
  ];

  for (const [name, call] of Object.entries(writes)) {
    for (const [label, failure, errorClass] of failures) {
      test(`${name}: ${label}`, async () => {
        const { client, fake, clock } = make([failure, ok({})], { maxRetries: 5 });
        await expect(call(client)).rejects.toThrow(errorClass);
        expect(fake.sent).toHaveLength(1);
        expect(clock.sleeps).toEqual([]);
      });
    }
  }

  test("a rate limit on a change keeps its Retry-After", async () => {
    const { client } = make([refusal(429, "rate_limited", { "retry-after": "3" })]);
    const error = await client.accounts.stop(ACCOUNT_ID).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBe(3);
  });

  test("a change takes no maxRetries", () => {
    const { client } = make([]);
    // @ts-expect-error a change is never retried, so it has no maxRetries to set
    void client.accounts.update(ACCOUNT_ID, {}, { maxRetries: 3 }).catch(() => {});
    // @ts-expect-error a change is never retried, so it has no maxRetries to set
    void client.webhooks.delete(WEBHOOK_ID, { maxRetries: 3 }).catch(() => {});
    void client.accounts.create(CREATE_BODY, { maxRetries: 3 }).catch(() => {});
    void client.brokers.checkServer("mt5", "Broker-Live", { maxRetries: 3 }).catch(() => {});
  });
});

describe("reads and checkServer are retried like other reads", () => {
  const reads: Record<string, (client: BrokersocketPartners) => Promise<unknown>> = {
    "accounts.list": (p) => p.accounts.list(),
    "accounts.get": (p) => p.accounts.get(ACCOUNT_ID),
    capacity: (p) => p.capacity(),
    "brokers.servers": (p) => p.brokers.servers("mt4", { q: "Broker" }),
    "brokers.checkServer": (p) => p.brokers.checkServer("mt5", "Broker-Live"),
    "webhooks.list": (p) => p.webhooks.list(),
    "webhooks.get": (p) => p.webhooks.get(WEBHOOK_ID),
    "webhooks.deliveries": (p) => p.webhooks.deliveries(WEBHOOK_ID, { state: "failed" }),
    "webhooks.delivery": (p) => p.webhooks.delivery(WEBHOOK_ID, DELIVERY_ID),
  };

  for (const [name, call] of Object.entries(reads)) {
    test(`${name}: 503 environment_unavailable, then the answer`, async () => {
      const answer = { ok: true };
      const { client, fake } = make([refusal(503, "environment_unavailable"), ok(answer)]);
      await expect(call(client)).resolves.toEqual(answer);
      expect(fake.sent).toHaveLength(2);
      expect(fake.sent[1]?.method).toBe(fake.sent[0]?.method);
      expect(fake.sent[1]?.url).toBe(fake.sent[0]?.url);
      expect(fake.sent[1]?.body).toBe(fake.sent[0]?.body);
    });
  }

  test("429 rate_limited is retried after Retry-After", async () => {
    const answer = { ok: true };
    const { client, fake, clock } = make([refusal(429, "rate_limited", { "retry-after": "2" }), ok(answer)]);
    await expect(client.webhooks.list()).resolves.toEqual(answer);
    expect(fake.sent).toHaveLength(2);
    expect(clock.sleeps).toEqual([2000]);
  });

  test("429 rate_limited with no Retry-After is raised at once", async () => {
    const { client, fake } = make([refusal(429, "rate_limited"), refusal(429, "rate_limited")]);
    const error = await client.accounts.list().catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBeNull();
    expect(fake.sent).toHaveLength(1);
  });

  test("429 login_throttled is never retried", async () => {
    const { client, fake } = make([refusal(429, "login_throttled", { "retry-after": "5" }), ok({})]);
    const error = await client.webhooks.list().catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBe(5);
    expect(fake.sent).toHaveLength(1);
  });

  test("a lost answer is retried, then raised when retries run out", async () => {
    const lost: Scripted = { answer: { fail: "after_write" } };
    const { client, fake } = make([lost, lost, lost]);
    await expect(client.accounts.list()).rejects.toThrow(APIConnectionError);
    expect(fake.sent).toHaveLength(3);
  });

  test("a bad key is raised at once", async () => {
    const { client, fake } = make([refusal(401, "invalid_api_key")]);
    await expect(client.accounts.list()).rejects.toThrow(AuthenticationError);
    expect(fake.sent).toHaveLength(1);
  });
});

const PARTNER_ERRORS: Array<[string, number, new (...args: never[]) => APIError, boolean?]> = [
  ["invalid_api_key", 401, AuthenticationError],
  ["organization_suspended", 403, APIError],
  ["slots_exhausted", 402, PaymentRequired],
  ["payment_required", 402, PaymentRequired],
  ["account_not_found", 404, NotFound],
  ["webhook_not_found", 404, NotFound],
  ["delivery_not_found", 404, NotFound],
  ["not_found", 404, NotFound],
  ["method_not_allowed", 405, APIError],
  ["idempotency_conflict", 409, Conflict],
  ["account_exists", 409, Conflict],
  ["account_conflict", 409, Conflict],
  ["external_account_id_taken", 409, Conflict],
  ["no_active_environment", 409, Conflict],
  ["account_deleting", 409, Conflict],
  ["account_not_running", 409, Conflict],
  ["account_busy", 409, Conflict],
  ["credentials_required", 409, Conflict],
  ["endpoint_limit", 409, Conflict],
  ["endpoint_paused", 409, Conflict],
  ["not_replayable", 409, Conflict],
  ["idempotency_key_required", 400, InvalidRequest],
  ["payload_too_large", 413, InvalidRequest],
  ["invalid_request", 422, InvalidRequest],
  ["unknown_field", 422, InvalidRequest],
  ["unsupported_platform", 422, InvalidRequest],
  ["unsupported_credentials", 422, InvalidRequest],
  ["server_not_found", 422, InvalidRequest],
  ["account_rejected", 422, InvalidRequest],
  ["rate_limited", 429, RateLimited, true],
  ["login_throttled", 429, RateLimited, true],
  ["replay_limit", 429, RateLimited, true],
  ["environment_full", 503, Unavailable],
  ["environment_unavailable", 503, Unavailable],
  ["server_check_unavailable", 503, Unavailable],
  ["outcome_unknown", 503, Unavailable],
  ["internal_error", 500, APIError],
];

describe("every Partner API refusal raises the right error", () => {
  test("every partner code has a policy", () => {
    const covered = (code: string) =>
      Object.hasOwn(CODE_POLICIES, code) ||
      Object.hasOwn(CONTROL_CODE_POLICIES, code) ||
      Object.hasOwn(PARTNER_CODE_POLICIES, code);
    expect(PARTNER_ERRORS.filter(([code]) => !covered(code)).map(([code]) => code)).toEqual([]);
    expect(PARTNER_CODE_POLICIES.outcome_unknown).toEqual({ error: Unavailable, trade: "maybe_sent", safe: "retry" });
  });

  test("outcome_unknown retries reads and create, but a change is still sent once", async () => {
    const failure = refusal(503, "outcome_unknown");
    const read = make([failure, ok({ ok: true })]);
    await expect(read.client.accounts.list()).resolves.toEqual({ ok: true });
    expect(read.fake.sent).toHaveLength(2);

    const write = make([failure, ok({})], { maxRetries: 5 });
    await expect(write.client.accounts.stop(ACCOUNT_ID)).rejects.toThrow(Unavailable);
    expect(write.fake.sent).toHaveLength(1);
    expect(write.clock.sleeps).toEqual([]);

    const create = make([failure, failure, failure]);
    const error = await create.client.accounts.create(CREATE_BODY, { idempotencyKey: "connect-1" }).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.idempotencyKey).toBe("connect-1");
    expect(error.cause).toBeInstanceOf(Unavailable);
    expect(create.fake.sent).toHaveLength(3);
  });

  for (const [code, status, errorClass, rateLimited] of PARTNER_ERRORS) {
    test(`${status} ${code}`, async () => {
      const body = { error: code, message: "..." };
      const { client, fake } = make(
        [{ answer: { respond: { status, body, ...(rateLimited ? { headers: { "retry-after": "7" } } : {}) } } }],
        { maxRetries: 0 },
      );
      const error = await client.accounts.list().catch((e) => e);
      expect(fake.sent).toHaveLength(1);
      expect(error).toBeInstanceOf(errorClass);
      if (errorClass === APIError) expect(error.constructor).toBe(APIError);
      expect(error).toMatchObject({ status, code, body });
      if (rateLimited) expect(error.retryAfter).toBe(7);
    });
  }

  test("the password, webhook secret and key never appear in an error", async () => {
    const { client } = make([refusal(422, "invalid_request")]);
    const error = await client.accounts.updateCredentials(ACCOUNT_ID, PASSWORD).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    const printed = inspect(error, { showHidden: true, depth: 5 });
    expect(printed).not.toContain(PASSWORD);
    expect(printed).not.toContain(PARTNER_KEY);
  });
});

describe("arguments", () => {
  test("ids are escaped into the path", async () => {
    const { client, fake } = make([ok({}), ok({}), ok({}), ok({}), ok({})]);
    await client.accounts.get("acc /1?x#y");
    await client.accounts.update("acc 1", { label: "x" });
    await client.webhooks.get("wh?x");
    await client.webhooks.delivery("wh?x", "wdl#1");
    await client.webhooks.replay("wh?x", "a/b");
    expect(fake.sent.map((s) => s.url)).toEqual([
      `${BASE}/v1/accounts/acc%20%2F1%3Fx%23y`,
      `${BASE}/v1/accounts/acc%201`,
      `${BASE}/v1/webhooks/wh%3Fx`,
      `${BASE}/v1/webhooks/wh%3Fx/deliveries/wdl%231`,
      `${BASE}/v1/webhooks/wh%3Fx/deliveries/a%2Fb/replay`,
    ]);
  });

  test("an empty id is refused before anything is sent", async () => {
    const { client, fake } = make([]);
    await expect(client.accounts.get("")).rejects.toThrow(TypeError);
    await expect(client.accounts.update("", {})).rejects.toThrow(TypeError);
    await expect(client.accounts.updateCredentials("", "pw")).rejects.toThrow(TypeError);
    await expect(client.accounts.start("")).rejects.toThrow(TypeError);
    await expect(client.accounts.stop("")).rejects.toThrow(TypeError);
    await expect(client.accounts.restart("")).rejects.toThrow(TypeError);
    await expect(client.accounts.delete("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.get("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.update("", {})).rejects.toThrow(TypeError);
    await expect(client.webhooks.delete("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.rotate("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.pause("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.resume("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.test("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.deliveries("")).rejects.toThrow(TypeError);
    await expect(client.webhooks.delivery("", DELIVERY_ID)).rejects.toThrow(TypeError);
    await expect(client.webhooks.delivery(WEBHOOK_ID, "")).rejects.toThrow(TypeError);
    await expect(client.webhooks.replay("", DELIVERY_ID)).rejects.toThrow(TypeError);
    await expect(client.webhooks.replay(WEBHOOK_ID, "")).rejects.toThrow(TypeError);
    expect(fake.sent).toHaveLength(0);
  });

  test('an id of "." or ".." is refused before anything is sent', async () => {
    const { client, fake } = make([]);
    for (const dots of [".", ".."]) {
      await expect(client.accounts.get(dots)).rejects.toThrow(TypeError);
      await expect(client.accounts.delete(dots)).rejects.toThrow(TypeError);
      await expect(client.webhooks.get(dots)).rejects.toThrow(TypeError);
      await expect(client.webhooks.delete(dots)).rejects.toThrow(TypeError);
      await expect(client.webhooks.delivery(WEBHOOK_ID, dots)).rejects.toThrow(TypeError);
      await expect(client.webhooks.replay(dots, DELIVERY_ID)).rejects.toThrow(TypeError);
    }
    expect(fake.sent).toHaveLength(0);
  });

  test("ids with dots in them are ordinary ids", async () => {
    const { client, fake } = make([ok({})]);
    await client.webhooks.get("wh.1");
    expect(fake.sent[0]?.url).toBe(`${BASE}/v1/webhooks/wh.1`);
  });

  test("a platform that is neither mt5 nor mt4 is refused before anything is sent", async () => {
    const { client, fake } = make([]);
    await expect(client.brokers.servers("ctrader" as never)).rejects.toThrow(TypeError);
    await expect(client.brokers.checkServer("ctrader" as never, "Broker-Live")).rejects.toThrow(TypeError);
    expect(fake.sent).toHaveLength(0);
  });
});
