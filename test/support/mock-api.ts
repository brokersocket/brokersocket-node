// A fetch that answers like the API, from the response examples in the committed OpenAPI document.

import { readFileSync } from "node:fs";

interface MediaType {
  example?: unknown;
  examples?: Record<string, { value: unknown }>;
}
interface Operation {
  responses: Record<string, { content?: Record<string, MediaType> }>;
}

const document = JSON.parse(readFileSync(new URL("../../openapi.json", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, Operation>>;
};

const routes = Object.entries(document.paths).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([method]) => ["get", "post", "patch", "delete", "put"].includes(method))
    .map(([method, operation]) => ({
      method: method.toUpperCase(),
      pattern: new RegExp(`^${path.replace(/\{[a-z]+\}/g, "[^/]+")}$`),
      operation,
    })),
);

/** The first example of the operation's first success answer, by status. A file's is its bytes. */
function successExample(operation: Operation): { status: number; body: unknown } {
  const status = Object.keys(operation.responses)
    .filter((s) => s.startsWith("2"))
    .sort()[0];
  const content = status ? operation.responses[status]?.content : undefined;
  const file = content?.["application/octet-stream"]?.example;
  if (status && typeof file === "string") return { status: Number(status), body: new TextEncoder().encode(file) };
  const media = content?.["application/json"];
  const body = media?.example ?? Object.values(media?.examples ?? {})[0]?.value;
  if (!status || body === undefined) throw new Error("The document has no success example for this operation");
  return { status: Number(status), body };
}

export interface MockApi {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  calls: Array<{ method: string; path: string; body?: unknown }>;
}

/** The document's example `name` for `method path` answering `status`, by the document's path template. */
export function documentExample(path: string, method: string, status: number, name: string): unknown {
  const media = document.paths[path]?.[method]?.responses[String(status)]?.content?.["application/json"];
  const example = media?.examples?.[name];
  if (!example) throw new Error(`The document has no example ${name} for ${method} ${path} ${status}`);
  return example.value;
}

/** The compile and upload services' answers, which the document doesn't have: every file is good. */
function serviceAnswer(method: string, url: URL): { status: number; body: unknown } | undefined {
  switch (`${method} ${url.origin}${url.pathname}`) {
    case "PUT https://uploads.brokersocket.com/v1/files":
      return { status: 200, body: { status: "clean", sha256: "..." } };
    case "POST https://compile.brokersocket.com/v1/compile":
      return {
        status: 200,
        body: {
          status: "compiled",
          file: "TrendBot.ex5",
          entry_file: "Experts/TrendBot.mq5",
          errors: 0,
          warnings: 0,
          diagnostics: [],
          compile_ms: 1240,
          dll_import: false,
          size: 4,
          sha256: "...",
          download_url: "https://compile.brokersocket.com/d/token",
          expires_at: "2026-12-26T14:05:00Z",
        },
      };
    case "GET https://compile.brokersocket.com/d/token":
      return { status: 200, body: new Uint8Array([1, 2, 3, 4]) };
  }
  return undefined;
}

const PARTNER_ORIGIN = "https://partners.brokersocket.com";
const PARTNER_ACCOUNT = {
  account_id: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f",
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
const PARTNER_WEBHOOK = {
  id: "wh_01j7k3m9qf2v8s5t6x4b0c1d2e",
  name: "Production",
  url: "https://example.com/hooks/brokersocket",
  events: ["account.connected", "account.status", "deal.created"],
  status: "active",
  secret_hint: "k2Pw",
  previous_secret_expires_at: null,
  last_failure: null,
  created_at: "2026-12-27T21:40:12.004Z",
};
const PARTNER_DELIVERY = {
  id: "wdl_01j7k3m9qf2v8s5t6x4b0c1d2e",
  endpoint_id: PARTNER_WEBHOOK.id,
  event_id: "evt_01j7k3m9qf2v8s5t6x4b0c1d2e",
  event_type: "deal.created",
  account_id: PARTNER_ACCOUNT.account_id,
  external_user_id: PARTNER_ACCOUNT.external_user_id,
  state: "delivered",
  http_status: 200,
  error: null,
  latency_ms: 118,
  at: "2026-12-28T09:14:03.530Z",
  test: false,
  replay_of: null,
  next_attempt_at: null,
};
const PARTNER_DELIVERY_DETAIL = {
  ...PARTNER_DELIVERY,
  payload: {
    id: PARTNER_DELIVERY.event_id,
    type: "deal.created",
    created_at: "2026-12-28T09:14:03.512Z",
    account: {
      account_id: PARTNER_ACCOUNT.account_id,
      external_user_id: PARTNER_ACCOUNT.external_user_id,
      external_account_id: PARTNER_ACCOUNT.external_account_id,
      platform: "mt5",
      region: "london",
      server: "Broker-Live",
      login: "510293",
    },
    data: {
      deal: 410771523,
      order: 410771510,
      position: 410771510,
      symbol: "EURUSD",
      type: "buy",
      entry: "in",
      reason: "expert",
      volume: 0.1,
      price: 1.08412,
      profit: 0,
      commission: -0.7,
      swap: 0,
      fee: 0,
      currency: "USD",
      magic: 0,
      comment: null,
      time: "2026-12-28T09:14:03.207Z",
    },
  },
  attempts: [],
};

/** The Partner API's answers, which the workspace API document doesn't have. */
function partnerAnswer(method: string, path: string, body: unknown): { status: number; body: unknown } | undefined {
  const id = path.split("/")[3] ?? "wh_1";
  switch (`${method} ${path}`) {
    case "GET /v1/accounts":
      return { status: 200, body: { accounts: [PARTNER_ACCOUNT], next_cursor: null } };
    case "POST /v1/accounts":
      return { status: 202, body: { ...PARTNER_ACCOUNT, status: "starting" } };
    case "GET /v1/capacity":
      return {
        status: 200,
        body: {
          committed_slots: 120,
          slots_used: 1,
          slots_available: 119,
          environments: [{ region: "london", status: "active", accounts: 1 }],
        },
      };
    case "GET /v1/brokers/mt5/servers":
    case "GET /v1/brokers/mt4/servers":
      return { status: 200, body: { servers: [{ server: "ICMarketsSC-Demo", company: "Raw Trading Ltd" }] } };
    case "POST /v1/brokers/mt5/servers/check":
    case "POST /v1/brokers/mt4/servers/check":
      return {
        status: 200,
        body: { server: (body as { server?: string })?.server ?? "", available: true, suggestions: [] },
      };
    case "GET /v1/webhooks":
      return { status: 200, body: { webhooks: [PARTNER_WEBHOOK] } };
    case "POST /v1/webhooks":
      return { status: 201, body: { ...PARTNER_WEBHOOK, secret: "whsec_example" } };
  }
  if (method === "POST" && /^\/v1\/accounts\/[^/]+\/(start|stop|restart|credentials)$/.test(path)) {
    return { status: 202, body: { ...PARTNER_ACCOUNT, status: "starting" } };
  }
  if (method === "DELETE" && /^\/v1\/accounts\/[^/]+$/.test(path)) {
    return { status: 200, body: { account_id: id, status: "deleted" } };
  }
  if (/^\/v1\/accounts\/[^/]+$/.test(path)) {
    return method === "GET" || method === "PATCH" ? { status: 200, body: PARTNER_ACCOUNT } : undefined;
  }
  if (method === "DELETE" && /^\/v1\/webhooks\/[^/]+$/.test(path)) {
    return { status: 200, body: { id, status: "deleted" } };
  }
  if (method === "POST" && /^\/v1\/webhooks\/[^/]+\/(rotate)$/.test(path)) {
    return { status: 200, body: { ...PARTNER_WEBHOOK, secret: "whsec_example" } };
  }
  if (method === "POST" && /^\/v1\/webhooks\/[^/]+\/(pause|resume)$/.test(path)) {
    return { status: 200, body: PARTNER_WEBHOOK };
  }
  if (method === "POST" && /^\/v1\/webhooks\/[^/]+\/test$/.test(path)) {
    return { status: 200, body: PARTNER_DELIVERY_DETAIL };
  }
  if (method === "GET" && /^\/v1\/webhooks\/[^/]+\/deliveries$/.test(path)) {
    return { status: 200, body: { deliveries: [PARTNER_DELIVERY], next_cursor: null } };
  }
  if (method === "POST" && /^\/v1\/webhooks\/[^/]+\/deliveries\/[^/]+\/replay$/.test(path)) {
    return { status: 200, body: PARTNER_DELIVERY_DETAIL };
  }
  if (method === "GET" && /^\/v1\/webhooks\/[^/]+\/deliveries\/[^/]+$/.test(path)) {
    return { status: 200, body: PARTNER_DELIVERY_DETAIL };
  }
  if (/^\/v1\/webhooks\/[^/]+$/.test(path)) {
    return method === "GET" || method === "PATCH" ? { status: 200, body: PARTNER_WEBHOOK } : undefined;
  }
  return undefined;
}

function respond({ status, body }: { status: number; body: unknown }): Response {
  if (!(body instanceof Uint8Array)) return Response.json(body, { status });
  return new Response(body, { status, headers: { "content-type": "application/octet-stream" } });
}

/**
 * A mock of the API and of the compile and upload services. `answer` replaces the document's example for the calls it returns an answer for;
 * it gets the call's JSON body, if it had one.
 */
export function mockApi(
  answer?: (method: string, path: string, body: unknown) => { status: number; body: unknown } | undefined,
): MockApi {
  const calls: MockApi["calls"] = [];
  return {
    calls,
    fetch: async (input, init) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      const method = init?.method ?? "GET";
      const sent = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname + url.search, ...(sent === undefined ? {} : { body: sent }) });
      const service = serviceAnswer(method, url);
      if (service) return respond(service);
      if (url.origin === PARTNER_ORIGIN) {
        const partner = partnerAnswer(method, url.pathname, sent);
        if (partner) return respond(partner);
        return Response.json({ error: "not_found", message: `${method} ${url.pathname}` }, { status: 404 });
      }
      const route = routes.find((r) => r.method === method && r.pattern.test(url.pathname));
      if (url.origin !== "https://api.brokersocket.com" || !route) {
        return Response.json({ error: "no_such_route", message: `${method} ${url.pathname}` }, { status: 404 });
      }
      return respond(answer?.(method, url.pathname, sent) ?? successExample(route.operation));
    },
  };
}
