// The Trade copier, webhook, rules, journal and hosted EA calls against the committed document: every
// operation has a method that sends its verb, path, query and body, returns the answer's envelope as it is, and
// raises the documented refusals as the right errors. Changes are sent once; reads are retried.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CONTROL_ERROR_CODES, OPERATIONS } from "../src/generated/tables.js";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  AuthenticationError,
  Brokersocket,
  Conflict,
  InvalidRequest,
  NotFound,
  PaymentRequired,
  RateLimited,
  RuleBlocked,
  Unavailable,
} from "../src/index.js";
import { CODE_POLICIES, CONTROL_CODE_POLICIES } from "../src/policy.js";
import { API_KEY, FakeClock, hangUntilAborted, type Scripted, ScriptedFetch } from "./support/fakes.js";

interface MediaType {
  example?: unknown;
  examples?: Record<string, { value: unknown }>;
}
interface DocOperation {
  operationId: string;
  parameters?: Array<{ name: string; in: string; example?: unknown }>;
  requestBody?: { content: Record<string, MediaType> };
  responses: Record<string, { content?: Record<string, MediaType> }>;
}

const document = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, DocOperation>>;
};

function docOperation(operationId: string): DocOperation {
  for (const item of Object.values(document.paths)) {
    for (const operation of Object.values(item)) {
      if (operation.operationId === operationId) return operation;
    }
  }
  throw new Error(`The document has no operation ${operationId}`);
}

function examplesOf(media: MediaType | undefined): unknown[] {
  if (!media) return [];
  if (media.example !== undefined) return [media.example];
  return Object.values(media.examples ?? {}).map((e) => e.value);
}

/** The first success status in the document, its example answer, and the same as the server sends it. */
function successAnswer(operationId: string): { example: unknown; answer: Scripted } {
  const responses = docOperation(operationId).responses;
  for (const status of Object.keys(responses)
    .filter((s) => s.startsWith("2"))
    .sort()) {
    const content = responses[status]?.content;
    const [example] = examplesOf(content?.["application/json"]);
    if (example !== undefined)
      return { example, answer: { answer: { respond: { status: Number(status), body: example } } } };
    const [file] = examplesOf(content?.["application/octet-stream"]);
    if (typeof file === "string") {
      const base64 = Buffer.from(file).toString("base64");
      return {
        example: new TextEncoder().encode(file),
        answer: { answer: { respond: { status: Number(status), base64 } } },
      };
    }
  }
  throw new Error(`${operationId} has no 2xx example`);
}

/** The document's example of the operation's success answer. */
function successExample(operationId: string): unknown {
  return successAnswer(operationId).example;
}

/** The document's example request body, which the tests send as it is. */
function bodyExample(operationId: string): unknown {
  const [example] = examplesOf(docOperation(operationId).requestBody?.content["application/json"]);
  if (example === undefined) throw new Error(`${operationId} has no request example`);
  return example;
}

/** A path parameter's example, the id each call is made with. */
function pathExample(operationId: string, name: string): string {
  const parameter = docOperation(operationId).parameters?.find((p) => p.name === name && p.in === "path");
  if (typeof parameter?.example !== "string") throw new Error(`${operationId} has no example ${name}`);
  return parameter.example;
}

const COPIER = pathExample("copier", "copier");
const FOLLOWER = pathExample("change_follower", "follower");
const TRACE = pathExample("copy_trace", "trace");
const WEBHOOK = pathExample("webhook", "webhook");
const DELIVERY = pathExample("webhook_delivery", "delivery");
const RULE = pathExample("rule", "rule");
const EXECUTION = pathExample("rule_execution", "execution");
const PACK = pathExample("apply_rule_preset", "pack");
const TRADE = pathExample("journal_trade", "trade");
const DATE = pathExample("journal_day", "date");
const ACCOUNT = pathExample("get_hosted_ea", "account");
const FILE = pathExample("replace_hosted_ea", "file");
const CHART = pathExample("update_hosted_ea_chart", "chart");

interface Method {
  call: (client: Brokersocket) => Promise<unknown>;
  /** What follows the document's path, filled with the ids above. */
  query?: string;
  /** Sends the document's request example. */
  sendsBody?: boolean;
}

const PREVIEW = {
  master: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f",
  follower: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d7a10",
  mode: "balance_ratio",
  value: 1.5,
  max_lots: "6",
} as const;

const JOURNAL_FILTERS = {
  account: ACCOUNT,
  currency: "USD",
  symbol: "XAUUSD",
  side: "long",
  outcome: "win",
  playbook: "none",
  tag: "tg_01kc3m9qh2a2b3c4d5e6f7a8b9",
  source: "copier:unnamed",
  review: "reviewed",
  from: "2026-12-01",
  to: "2026-12-17",
  tz: "Europe/London",
  q: "sweep",
} as const;
const JOURNAL_FILTERS_QUERY =
  `?account=${ACCOUNT}&currency=USD&symbol=XAUUSD&side=long&outcome=win&playbook=none` +
  "&tag=tg_01kc3m9qh2a2b3c4d5e6f7a8b9&source=copier%3Aunnamed&review=reviewed" +
  "&from=2026-12-01&to=2026-12-17&tz=Europe%2FLondon&q=sweep";

const METHODS: Record<string, Method> = {
  list_copiers: { call: (c) => c.copiers.list() },
  create_copier: { call: (c) => c.copiers.create(bodyExample("create_copier") as never), sendsBody: true },
  preview_copier: {
    call: (c) => c.copiers.preview(PREVIEW),
    query: `?master=${PREVIEW.master}&follower=${PREVIEW.follower}&mode=balance_ratio&value=1.5&max_lots=6`,
  },
  copier: { call: (c) => c.copiers.get(COPIER) },
  update_copier: { call: (c) => c.copiers.update(COPIER, bodyExample("update_copier") as never), sendsBody: true },
  delete_copier: { call: (c) => c.copiers.delete(COPIER) },
  engage_copier_kill_switch: { call: (c) => c.copiers.engageKillSwitch(COPIER) },
  lift_copier_kill_switch: { call: (c) => c.copiers.liftKillSwitch(COPIER) },
  add_follower: { call: (c) => c.copiers.addFollower(COPIER, bodyExample("add_follower") as never), sendsBody: true },
  change_follower: {
    call: (c) => c.copiers.changeFollower(COPIER, FOLLOWER, bodyExample("change_follower") as never),
    sendsBody: true,
  },
  remove_follower: { call: (c) => c.copiers.removeFollower(COPIER, FOLLOWER) },
  follower_symbols: { call: (c) => c.copiers.followerSymbols(COPIER, FOLLOWER) },
  put_follower_symbols: {
    call: (c) => c.copiers.putFollowerSymbols(COPIER, FOLLOWER, bodyExample("put_follower_symbols") as never),
    sendsBody: true,
  },
  rescan_follower_symbols: { call: (c) => c.copiers.rescanFollowerSymbols(COPIER, FOLLOWER) },
  copier_status: { call: (c) => c.copiers.status(COPIER) },
  copy_traces: {
    call: (c) => c.copiers.traces(COPIER, { follower: FOLLOWER, result: "failed", limit: 20 }),
    query: `?follower=${FOLLOWER}&result=failed&limit=20`,
  },
  copy_trace: { call: (c) => c.copiers.trace(COPIER, TRACE) },
  copier_scorecard: { call: (c) => c.copiers.scorecard(COPIER, { days: 7 }), query: "?days=7" },
  list_webhooks: { call: (c) => c.webhooks.list() },
  create_webhook: { call: (c) => c.webhooks.create(bodyExample("create_webhook") as never), sendsBody: true },
  webhook: { call: (c) => c.webhooks.get(WEBHOOK) },
  update_webhook: { call: (c) => c.webhooks.update(WEBHOOK, bodyExample("update_webhook") as never), sendsBody: true },
  delete_webhook: { call: (c) => c.webhooks.delete(WEBHOOK) },
  rotate_webhook_secret: { call: (c) => c.webhooks.rotateSecret(WEBHOOK) },
  pause_webhook: { call: (c) => c.webhooks.pause(WEBHOOK) },
  resume_webhook: { call: (c) => c.webhooks.resume(WEBHOOK) },
  test_webhook: { call: (c) => c.webhooks.test(WEBHOOK, bodyExample("test_webhook") as never), sendsBody: true },
  webhook_deliveries: {
    call: (c) => c.webhooks.deliveries(WEBHOOK, { status: "failed", limit: 10 }),
    query: "?status=failed&limit=10",
  },
  webhook_delivery: { call: (c) => c.webhooks.delivery(WEBHOOK, DELIVERY) },
  replay_webhook_delivery: { call: (c) => c.webhooks.replayDelivery(WEBHOOK, DELIVERY) },
  retry_webhook_delivery: { call: (c) => c.webhooks.retryDelivery(WEBHOOK, DELIVERY) },
  list_rules: {
    call: (c) => c.rules.list({ account: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f", scope: "position", status: "active" }),
    query: "?account=acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f&scope=position&status=active",
  },
  create_rule: { call: (c) => c.rules.create(bodyExample("create_rule") as never), sendsBody: true },
  preview_rule: { call: (c) => c.rules.preview(bodyExample("preview_rule") as never), sendsBody: true },
  rule_status: {
    call: (c) => c.rules.status({ account: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f" }),
    query: "?account=acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f",
  },
  rule: { call: (c) => c.rules.get(RULE) },
  update_rule: {
    call: (c) => c.rules.update(RULE, bodyExample("update_rule") as never),
    sendsBody: true,
  },
  delete_rule: { call: (c) => c.rules.delete(RULE) },
  lift_rule_lock: {
    call: (c) => c.rules.liftLock(RULE, bodyExample("lift_rule_lock") as never),
    sendsBody: true,
  },
  list_rule_presets: { call: (c) => c.rules.presets() },
  apply_rule_preset: {
    call: (c) => c.rules.applyPreset(PACK, bodyExample("apply_rule_preset") as never),
    sendsBody: true,
  },
  clone_rules: { call: (c) => c.rules.clone(bodyExample("clone_rules") as never), sendsBody: true },
  list_rule_executions: {
    call: (c) =>
      c.rules.executions({
        account: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f",
        rule: RULE,
        outcome: "applied",
        since: "2026-12-01T00:00:00Z",
        cursor: "1798036277204-ev_01kc3m9qf2v8s5t6x4b0c1d2e7",
        limit: 50,
      }),
    query:
      "?account=acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f&rule=" +
      `${RULE}&outcome=applied&since=2026-12-01T00%3A00%3A00Z` +
      "&cursor=1798036277204-ev_01kc3m9qf2v8s5t6x4b0c1d2e7&limit=50",
  },
  rule_execution: { call: (c) => c.rules.execution(EXECUTION) },
  list_journal_trades: {
    call: (c) => c.journal.trades({ ...JOURNAL_FILTERS, page: 2, per_page: 50 }),
    query: `${JOURNAL_FILTERS_QUERY}&page=2&per_page=50`,
  },
  journal_trade: { call: (c) => c.journal.trade(TRADE) },
  update_journal_trade: {
    call: (c) => c.journal.updateTrade(TRADE, bodyExample("update_journal_trade") as never),
    sendsBody: true,
  },
  journal_stats: { call: (c) => c.journal.stats(JOURNAL_FILTERS), query: JOURNAL_FILTERS_QUERY },
  list_journal_playbooks: { call: (c) => c.journal.playbooks() },
  list_journal_tags: { call: (c) => c.journal.tags() },
  journal_day: {
    call: (c) => c.journal.day(DATE, { account: ACCOUNT, tz: "Europe/London" }),
    query: `?account=${ACCOUNT}&tz=Europe%2FLondon`,
  },
  update_journal_day: {
    call: (c) =>
      c.journal.updateDay(DATE, bodyExample("update_journal_day") as never, { account: ACCOUNT, tz: "Europe/London" }),
    query: `?account=${ACCOUNT}&tz=Europe%2FLondon`,
    sendsBody: true,
  },
  list_hosted_eas: { call: (c) => c.hostedEas.list() },
  get_hosted_ea: { call: (c) => c.hostedEas.get(ACCOUNT) },
  get_hosted_ea_logs: {
    call: (c) =>
      c.hostedEas.logs(ACCOUNT, "experts", {
        since_ms: 1790000000000,
        current_run: true,
        chart: CHART,
        problems_only: false,
        limit: 50,
      }),
    query: `?since_ms=1790000000000&current_run=true&chart=${CHART}&problems_only=false&limit=50`,
  },
  create_ea_compile_url: {
    call: (c) => c.hostedEas.createCompileUrl(bodyExample("create_ea_compile_url") as never),
    sendsBody: true,
  },
  create_ea_upload_url: {
    call: (c) => c.hostedEas.createUploadUrl(ACCOUNT, bodyExample("create_ea_upload_url") as never),
    sendsBody: true,
  },
  attach_hosted_ea: {
    call: (c) => c.hostedEas.attach(ACCOUNT, bodyExample("attach_hosted_ea") as never),
    sendsBody: true,
  },
  replace_hosted_ea: {
    call: (c) => c.hostedEas.replace(ACCOUNT, FILE, bodyExample("replace_hosted_ea") as never),
    sendsBody: true,
  },
  rollback_hosted_ea: {
    call: (c) => c.hostedEas.rollback(ACCOUNT, FILE, bodyExample("rollback_hosted_ea") as never),
    sendsBody: true,
  },
  update_hosted_ea_urls: {
    call: (c) => c.hostedEas.updateUrls(ACCOUNT, FILE, bodyExample("update_hosted_ea_urls") as never),
    sendsBody: true,
  },
  delete_hosted_ea: { call: (c) => c.hostedEas.delete(ACCOUNT, FILE) },
  attach_hosted_ea_chart: {
    call: (c) => c.hostedEas.attachChart(ACCOUNT, FILE, bodyExample("attach_hosted_ea_chart") as never),
    sendsBody: true,
  },
  update_hosted_ea_chart: {
    call: (c) => c.hostedEas.updateChart(ACCOUNT, CHART, bodyExample("update_hosted_ea_chart") as never),
    sendsBody: true,
  },
  delete_hosted_ea_chart: { call: (c) => c.hostedEas.deleteChart(ACCOUNT, CHART) },
  update_hosted_ea_auto_trading: {
    call: (c) => c.hostedEas.updateAutoTrading(ACCOUNT, bodyExample("update_hosted_ea_auto_trading") as never),
    sendsBody: true,
  },
  control_hosted_ea: {
    call: (c) => c.hostedEas.control(ACCOUNT, bodyExample("control_hosted_ea") as never),
    sendsBody: true,
  },
  list_hosted_ea_data_files: { call: (c) => c.hostedEas.dataFiles(ACCOUNT) },
  commit_hosted_ea_data_file: {
    call: (c) => c.hostedEas.commitDataFile(ACCOUNT, bodyExample("commit_hosted_ea_data_file") as never),
    sendsBody: true,
  },
  read_hosted_ea_data_file: {
    call: (c) => c.hostedEas.readDataFile(ACCOUNT, "state/levels.csv"),
    query: "?path=state%2Flevels.csv",
  },
  delete_hosted_ea_data_file: {
    call: (c) => c.hostedEas.deleteDataFile(ACCOUNT, "state/levels.csv"),
    query: "?path=state%2Flevels.csv",
  },
};

const CONTROL_OPERATIONS = OPERATIONS.filter((op) => !op.path.startsWith("/v1/accounts/{account}"));
const READS = CONTROL_OPERATIONS.filter((op) => op.method === "GET" || op.operationId === "preview_rule");
const WRITES = CONTROL_OPERATIONS.filter((op) => op.method !== "GET" && op.operationId !== "preview_rule");

const IDS: Record<string, string> = {
  copier: COPIER,
  follower: FOLLOWER,
  trace: TRACE,
  webhook: WEBHOOK,
  delivery: DELIVERY,
  rule: RULE,
  execution: EXECUTION,
  pack: PACK,
  trade: TRADE,
  date: DATE,
  account: ACCOUNT,
  file: FILE,
  chart: CHART,
  kind: "experts",
};

function expectedUrl(path: string, query = ""): string {
  return `https://api.brokersocket.com${path.replace(/\{([a-z]+)\}/g, (_m, name: string) => IDS[name] ?? "?")}${query}`;
}

function method(operationId: string): Method {
  const found = METHODS[operationId];
  if (!found) throw new Error(`No method for ${operationId}`);
  return found;
}

function client(script: Scripted[], options: { maxRetries?: number } = {}) {
  const clock = new FakeClock();
  const fake = new ScriptedFetch(script, clock);
  const made = new Brokersocket({ apiKey: API_KEY, fetch: fake.fetch, clock, random: () => 0.5, ...options });
  return { client: made, fake, clock };
}

const refusal = (status: number, error: string, headers?: Record<string, string>) =>
  ({ answer: { respond: { status, body: { error, message: "..." }, ...(headers ? { headers } : {}) } } }) as const;

describe("every operation outside an account has a client method", () => {
  test("no operation outside an account is missing from the method table", () => {
    expect(CONTROL_OPERATIONS.length).toBeGreaterThan(0);
    const missing = CONTROL_OPERATIONS.map((op) => op.operationId).filter((id) => !(id in METHODS));
    expect(missing).toEqual([]);
    const extra = Object.keys(METHODS).filter((id) => !CONTROL_OPERATIONS.some((op) => op.operationId === id));
    expect(extra).toEqual([]);
  });

  test("none of them takes an Idempotency-Key", () => {
    expect(CONTROL_OPERATIONS.filter((op) => op.keyed)).toEqual([]);
  });

  for (const op of CONTROL_OPERATIONS) {
    test(`${op.operationId}: ${op.method} ${op.path} returns the document's answer as it is`, async () => {
      const { call, query, sendsBody } = method(op.operationId);
      const { example, answer } = successAnswer(op.operationId);
      const { client: made, fake } = client([answer]);
      await expect(call(made)).resolves.toEqual(example);
      const sent = fake.sent[0];
      expect(fake.sent).toHaveLength(1);
      expect(sent?.method).toBe(op.method);
      expect(sent?.url).toBe(expectedUrl(op.path, query));
      expect(sent?.headers.authorization).toBe(`Bearer ${API_KEY}`);
      expect(sent?.headers["idempotency-key"]).toBeUndefined();
      if (sendsBody) {
        expect(JSON.parse(sent?.body ?? "")).toEqual(bodyExample(op.operationId));
        expect(sent?.headers["content-type"]).toBe("application/json");
      } else {
        expect(sent?.body).toBeUndefined();
        expect(sent?.headers["content-type"]).toBeUndefined();
      }
    });
  }
});

/** The error class each documented refusal raises, by its code. */
const ERROR_FOR_CODE: Record<string, new (...args: never[]) => APIError> = {
  missing_api_key: AuthenticationError,
  invalid_api_key: AuthenticationError,
  rate_limited: RateLimited,
  not_found: NotFound,
  invalid: InvalidRequest,
  invalid_request: InvalidRequest,
  payload_too_large: InvalidRequest,
  payment_required: PaymentRequired,
  conflict: Conflict,
  too_many_webhooks: Conflict,
  endpoint_paused: Conflict,
  not_retrying: Conflict,
  not_replayable: Conflict,
  host_unavailable: Unavailable,
  compiler_unavailable: Unavailable,
  not_ready: Unavailable,
  control_unavailable: Unavailable,
  rule_blocked: RuleBlocked,
};

describe("the document's refusals raise the right errors", () => {
  test("every code these calls answer has a policy", () => {
    const covered = (code: string) => Object.hasOwn(CODE_POLICIES, code) || Object.hasOwn(CONTROL_CODE_POLICIES, code);
    expect(CONTROL_ERROR_CODES.filter((code) => !covered(code))).toEqual([]);
    expect(CONTROL_ERROR_CODES.filter((code) => !(code in ERROR_FOR_CODE))).toEqual([]);
  });

  for (const op of CONTROL_OPERATIONS) {
    const responses = docOperation(op.operationId).responses;
    for (const [status, response] of Object.entries(responses)) {
      if (status.startsWith("2")) continue;
      for (const body of examplesOf(response.content?.["application/json"])) {
        const code = (body as { error: string }).error;
        test(`${op.operationId}: ${status} ${code}`, async () => {
          const { client: made, fake } = client([{ answer: { respond: { status: Number(status), body } } }], {
            maxRetries: 0,
          });
          const error = await method(op.operationId)
            .call(made)
            .catch((e) => e);
          expect(error).toBeInstanceOf(ERROR_FOR_CODE[code] ?? Error);
          expect(error).toMatchObject({ status: Number(status), code, body });
          expect(fake.sent).toHaveLength(1);
        });
      }
    }
  }

  test("a rule's invalid fields are on the error, by path", async () => {
    const body = {
      error: "invalid",
      message: "The value must be above 0.",
      errors: { "stages.0.when.value": ["The value must be above 0."] },
    };
    const { client: made } = client([{ answer: { respond: { status: 422, body } } }]);
    const error = await made.rules.create(bodyExample("create_rule") as never).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.fieldErrors).toEqual(body.errors);
    expect(error.message).toBe("422 invalid: The value must be above 0.");
  });

  test("a copier's invalid fields are on the error, by path", async () => {
    const body = {
      error: "invalid",
      message: "The sizing value must be above 0.",
      errors: { "followers.0.settings.sizing.value": ["The sizing value must be above 0."] },
    };
    const { client: made } = client([{ answer: { respond: { status: 422, body } } }]);
    const error = await made.copiers.create(bodyExample("create_copier") as never).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.fieldErrors).toEqual(body.errors);
    expect(error.message).toBe("422 invalid: The sizing value must be above 0.");
  });

  test("a refusal that names no field has no field errors", async () => {
    const { client: made } = client([refusal(422, "invalid_request")]);
    const error = await made.webhooks.create(bodyExample("create_webhook") as never).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.fieldErrors).toEqual({});
  });

  test("an unknown copier and a route the API doesn't have are both NotFound, and not retried", async () => {
    const { client: made, fake } = client([refusal(404, "not_found"), refusal(404, "not_found")]);
    await expect(made.copiers.get("cp_gone")).rejects.toThrow(NotFound);
    await expect(made.webhooks.delivery(WEBHOOK, "wdl_gone")).rejects.toThrow(NotFound);
    expect(fake.sent).toHaveLength(2);
  });
});

describe("a change is sent once, whatever retries allow", () => {
  const failures: Array<[string, Scripted, new (...args: never[]) => Error]> = [
    ["the connection never opened", { answer: { fail: "connect" } }, APIConnectionError],
    ["the answer was lost after sending", { answer: { fail: "after_write" } }, APIConnectionError],
    ["503 control_unavailable", refusal(503, "control_unavailable"), Unavailable],
    ["503 host_unavailable", refusal(503, "host_unavailable"), Unavailable],
    ["429 rate_limited with Retry-After", refusal(429, "rate_limited", { "retry-after": "1" }), RateLimited],
    ["a 502 page from a proxy", { answer: { respond: { status: 502, text: "<html>Bad gateway</html>" } } }, APIError],
    ["a 200 that isn't JSON", { answer: { respond: { status: 200, text: "ok" } } }, APIError],
  ];

  for (const op of WRITES) {
    for (const [label, answer, errorClass] of failures) {
      test(`${op.operationId}: ${label}`, async () => {
        // A second answer is scripted, so a retry would succeed if the client made one.
        const { answer: ok } = successAnswer(op.operationId);
        const { client: made, fake, clock } = client([answer, ok], { maxRetries: 5 });
        await expect(method(op.operationId).call(made)).rejects.toThrow(errorClass);
        expect(fake.sent).toHaveLength(1);
        expect(clock.sleeps).toEqual([]);
      });
    }
  }

  test("a rate limit on a change keeps its Retry-After for the caller", async () => {
    const { client: made } = client([refusal(429, "rate_limited", { "retry-after": "3" })]);
    const error = await made.copiers.engageKillSwitch(COPIER).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBe(3);
  });

  test("a change takes no maxRetries, and a rules preview takes the read options", () => {
    const { client: made } = client([]);
    // @ts-expect-error a change is never retried, so it has no maxRetries to set
    void made.webhooks.pause(WEBHOOK, { maxRetries: 3 }).catch(() => {});
    // @ts-expect-error a rules change is never retried, so it has no maxRetries to set
    void made.rules.delete(RULE, { maxRetries: 3 }).catch(() => {});
    // @ts-expect-error a journal change is never retried, so it has no maxRetries to set
    void made.journal.updateDay(DATE, {}, {}, { maxRetries: 3 }).catch(() => {});
    // @ts-expect-error a hosted EA change is never retried, so it has no maxRetries to set
    void made.hostedEas.delete(ACCOUNT, FILE, { maxRetries: 3 }).catch(() => {});
    void made.rules.preview(bodyExample("preview_rule") as never, { maxRetries: 3 }).catch(() => {});
  });
});

describe("a read is retried like any other read", () => {
  for (const op of READS) {
    test(`${op.operationId}: 503 control_unavailable, then the answer`, async () => {
      const { example, answer } = successAnswer(op.operationId);
      const { client: made, fake } = client([refusal(503, "control_unavailable"), answer]);
      await expect(method(op.operationId).call(made)).resolves.toEqual(example);
      expect(fake.sent).toHaveLength(2);
      expect(fake.sent[1]?.url).toBe(fake.sent[0]?.url);
      expect(fake.sent[1]?.body).toBe(fake.sent[0]?.body);
    });
  }

  test("429 rate_limited is retried after Retry-After", async () => {
    const answer = successExample("list_copiers");
    const {
      client: made,
      fake,
      clock,
    } = client([
      refusal(429, "rate_limited", { "retry-after": "2" }),
      { answer: { respond: { status: 200, body: answer } } },
    ]);
    await expect(made.copiers.list()).resolves.toEqual(answer);
    expect(fake.sent).toHaveLength(2);
    expect(clock.sleeps).toEqual([2000]);
  });

  test("429 rate_limited with no Retry-After is raised at once", async () => {
    const { client: made, fake } = client([refusal(429, "rate_limited"), refusal(429, "rate_limited")]);
    const error = await made.webhooks.list().catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBeNull();
    expect(fake.sent).toHaveLength(1);
  });

  test("a lost answer is retried, then raised when retries run out", async () => {
    const lost = { answer: { fail: "after_write" } } as const;
    const { client: made, fake } = client([lost, lost, lost]);
    await expect(made.copiers.status(COPIER)).rejects.toThrow(APIConnectionError);
    expect(fake.sent).toHaveLength(3);
  });

  test("a bad key is raised at once", async () => {
    const { client: made, fake } = client([refusal(401, "invalid_api_key")]);
    await expect(made.copiers.list()).rejects.toThrow(AuthenticationError);
    expect(fake.sent).toHaveLength(1);
  });
});

describe("arguments", () => {
  test("ids are escaped into the path", async () => {
    const { client: made, fake } = client([
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
    ]);
    await made.copiers.trace("cp 1", "a/b");
    await made.webhooks.delivery("wh?x", "wdl#1");
    await made.rules.get("rl 1");
    await made.rules.execution("ev/1");
    await made.journal.day("17/12");
    await made.hostedEas.replace("acc 1", "f/1", bodyExample("replace_hosted_ea") as never);
    await made.hostedEas.deleteDataFile("acc_1", "a&b=c#1.csv");
    expect(fake.sent.map((s) => s.url)).toEqual([
      "https://api.brokersocket.com/v1/copiers/cp%201/traces/a%2Fb",
      "https://api.brokersocket.com/v1/webhooks/wh%3Fx/deliveries/wdl%231",
      "https://api.brokersocket.com/v1/rules/rl%201",
      "https://api.brokersocket.com/v1/rules/executions/ev%2F1",
      "https://api.brokersocket.com/v1/journal/days/17%2F12",
      "https://api.brokersocket.com/v1/ea/accounts/acc%201/files/f%2F1/replace",
      "https://api.brokersocket.com/v1/ea/accounts/acc_1/data-files/content?path=a%26b%3Dc%231.csv",
    ]);
  });

  test("an empty id is refused before anything is sent", async () => {
    const { client: made, fake } = client([]);
    await expect(made.copiers.get("")).rejects.toThrow(TypeError);
    await expect(made.copiers.removeFollower(COPIER, "")).rejects.toThrow(TypeError);
    await expect(made.webhooks.replayDelivery("", DELIVERY)).rejects.toThrow(TypeError);
    await expect(made.webhooks.update(undefined as unknown as string, {})).rejects.toThrow(TypeError);
    await expect(made.rules.get("")).rejects.toThrow(TypeError);
    await expect(made.rules.delete("")).rejects.toThrow(TypeError);
    await expect(made.rules.liftLock("", { confirm: true })).rejects.toThrow(TypeError);
    await expect(made.rules.execution("")).rejects.toThrow(TypeError);
    await expect(made.rules.applyPreset("", { accounts: [] })).rejects.toThrow(TypeError);
    await expect(made.journal.updateTrade("", {})).rejects.toThrow(TypeError);
    await expect(made.journal.updateDay("", {})).rejects.toThrow(TypeError);
    await expect(made.hostedEas.delete(ACCOUNT, "")).rejects.toThrow(TypeError);
    await expect(made.hostedEas.deleteDataFile("", "levels.csv")).rejects.toThrow(TypeError);
    expect(fake.sent).toHaveLength(0);
  });

  test('an id of "." or ".." is refused before anything is sent, as it would move the call elsewhere', async () => {
    const { client: made, fake } = client([]);
    for (const dots of [".", ".."]) {
      await expect(made.copiers.removeFollower(COPIER, dots)).rejects.toThrow(TypeError);
      await expect(made.copiers.delete(dots)).rejects.toThrow(TypeError);
      await expect(made.copiers.trace(COPIER, dots)).rejects.toThrow(TypeError);
      await expect(made.webhooks.delete(dots)).rejects.toThrow(TypeError);
      await expect(made.webhooks.retryDelivery(WEBHOOK, dots)).rejects.toThrow(TypeError);
      await expect(made.rules.get(dots)).rejects.toThrow(TypeError);
      await expect(made.rules.delete(dots)).rejects.toThrow(TypeError);
      await expect(made.rules.execution(dots)).rejects.toThrow(TypeError);
      await expect(made.rules.applyPreset(dots, { accounts: [] })).rejects.toThrow(TypeError);
      await expect(made.journal.updateTrade(dots, {})).rejects.toThrow(TypeError);
      await expect(made.journal.day(dots)).rejects.toThrow(TypeError);
      await expect(made.hostedEas.delete(ACCOUNT, dots)).rejects.toThrow(TypeError);
      await expect(made.hostedEas.deleteChart(ACCOUNT, dots)).rejects.toThrow(TypeError);
      await expect(made.hostedEas.logs(ACCOUNT, dots as "journal")).rejects.toThrow(TypeError);
    }
    expect(fake.sent).toHaveLength(0);
  });

  test("ids with dots in them are ordinary ids", async () => {
    const { client: made, fake } = client([{ answer: { respond: { status: 200, body: {} } } }]);
    await made.copiers.removeFollower("cp.1", "...");
    expect(fake.sent[0]?.url).toBe("https://api.brokersocket.com/v1/copiers/cp.1/followers/...");
  });

  test("a query with nothing set sends no query string, and a test sends no body", async () => {
    const { client: made, fake } = client([
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
      { answer: { respond: { status: 200, body: {} } } },
    ]);
    await made.copiers.traces(COPIER);
    await made.webhooks.deliveries(WEBHOOK, {});
    await made.webhooks.test(WEBHOOK);
    await made.rules.list();
    await made.rules.status();
    await made.rules.executions();
    expect(fake.sent.map((s) => s.url)).toEqual([
      `https://api.brokersocket.com/v1/copiers/${COPIER}/traces`,
      `https://api.brokersocket.com/v1/webhooks/${WEBHOOK}/deliveries`,
      `https://api.brokersocket.com/v1/webhooks/${WEBHOOK}/test`,
      "https://api.brokersocket.com/v1/rules",
      "https://api.brokersocket.com/v1/rules/status",
      "https://api.brokersocket.com/v1/rules/executions",
    ]);
    expect(fake.sent[2]?.body).toBeUndefined();
  });

  test("a trace page's position is sent as it came", async () => {
    const { client: made, fake } = client([{ answer: { respond: { status: 200, body: {} } } }]);
    await made.copiers.traces(COPIER, { cursor: "1794067200000:acc_1-42-cf_y", code: "max_lots" });
    expect(fake.sent[0]?.url).toBe(
      `https://api.brokersocket.com/v1/copiers/${COPIER}/traces?cursor=1794067200000%3Aacc_1-42-cf_y&code=max_lots`,
    );
  });
});

describe("how long a call may take", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function timesOutAfter(call: (made: Brokersocket) => Promise<unknown>, timeoutMs?: number) {
    vi.useFakeTimers();
    const fake = new ScriptedFetch([{ answer: hangUntilAborted }]);
    const made = new Brokersocket({
      apiKey: API_KEY,
      fetch: fake.fetch,
      maxRetries: 0,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    let settled: unknown;
    const pending = call(made).catch((e) => {
      settled = e;
    });
    const steps = [];
    for (const at of [39_999, 40_001, 94_999, 95_001]) {
      await vi.advanceTimersByTimeAsync(at - (steps.at(-1) ?? 0));
      steps.push(at);
      if (settled) break;
    }
    await pending;
    expect(settled).toBeInstanceOf(APITimeoutError);
    return { error: settled as APITimeoutError, at: steps.at(-1) };
  }

  test("a copier call waits up to 95 s by default, as the gateway gives it up to 90 s", async () => {
    const { error, at } = await timesOutAfter((made) => made.copiers.engageKillSwitch(COPIER));
    expect(at).toBe(95_001);
    expect(error.message).toBe("No answer within 95 s");
  });

  test("a rules call waits up to 95 s by default, as the gateway gives it up to 90 s", async () => {
    const { error, at } = await timesOutAfter((made) => made.rules.create(bodyExample("create_rule") as never));
    expect(at).toBe(95_001);
    expect(error.message).toBe("No answer within 95 s");
  });

  test("a rules preview waits up to 95 s by default too", async () => {
    const { error, at } = await timesOutAfter((made) => made.rules.preview(bodyExample("preview_rule") as never));
    expect(at).toBe(95_001);
    expect(error.message).toBe("No answer within 95 s");
  });

  test("a hosted EA call waits up to 95 s by default, as the gateway gives it up to 90 s", async () => {
    const { at } = await timesOutAfter((made) => made.hostedEas.control(ACCOUNT, { action: "restart" }));
    expect(at).toBe(95_001);
  });

  test("a journal call keeps the client's 40 s", async () => {
    const { at } = await timesOutAfter((made) => made.journal.trades());
    expect(at).toBe(40_001);
  });

  test("a webhook call keeps the client's 40 s", async () => {
    const { at } = await timesOutAfter((made) => made.webhooks.list());
    expect(at).toBe(40_001);
  });

  test("the client's timeoutMs applies to rules calls too", async () => {
    const { at } = await timesOutAfter((made) => made.rules.list(), 40_000);
    expect(at).toBe(40_001);
  });

  test("the client's timeoutMs applies to copier calls too", async () => {
    const { at } = await timesOutAfter((made) => made.copiers.status(COPIER), 40_000);
    expect(at).toBe(40_001);
  });

  test("a call's own timeoutMs wins", async () => {
    const { at } = await timesOutAfter((made) => made.copiers.engageKillSwitch(COPIER, { timeoutMs: 40_000 }));
    expect(at).toBe(40_001);
  });
});
