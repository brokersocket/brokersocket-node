// Runs every TypeScript example in README.md, as written, against a mock of the API.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { documentExample, mockApi } from "./support/mock-api.js";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const examples = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
const folder = new URL("./.readme/", import.meta.url);
const entry = new URL("../src/index.ts", import.meta.url).pathname;

beforeAll(() => mkdirSync(folder, { recursive: true }));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the README has examples", () => {
  expect(examples.length).toBeGreaterThan(0);
});

// The document's first close-all example has no cancellation fields; one with cancel_pending gets
// the example that has them.
const flattened = documentExample("/v1/accounts/{account}/positions/close-all", "post", 200, "flattened");
const flattenAnswer = (method: string, path: string, body: unknown) =>
  method === "POST" && path.endsWith("/positions/close-all") && (body as { cancel_pending?: boolean })?.cancel_pending
    ? { status: 200, body: flattened }
    : undefined;

/**
 * The runtime's WebSocket, for the price stream example: it opens, sends `connected` and a tick, then
 * closes with 1000, which ends the example's loop.
 */
class ExampleSocket extends EventTarget {
  static opened: ExampleSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];

  constructor(
    readonly url: string,
    readonly init: { headers: Record<string, string> },
  ) {
    super();
    ExampleSocket.opened.push(this);
    setTimeout(() => this.#play(), 0);
  }

  #play(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
    const connected = {
      type: "connected",
      account: "acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f",
      connected: true,
      max_symbols: 50,
      subscribed: ["EURUSD", "XAUUSD"],
      pending: [],
      unknown: [],
    };
    const tick = { type: "tick", symbol: "EURUSD", bid: 1.085, ask: 1.0851, last: 0, volume: 0, flags: 6, time_msc: 1 };
    for (const data of [connected, tick]) {
      this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(data) }));
    }
    this.close(1000);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
  }
}

examples.forEach((code, index) => {
  test(`README example ${index + 1} runs`, async () => {
    const api = mockApi(flattenAnswer);
    vi.stubEnv("BROKERSOCKET_API_KEY", "bsk_example");
    vi.stubEnv("BROKERSOCKET_PARTNER_KEY", "bsp_example");
    vi.stubGlobal("fetch", api.fetch);
    ExampleSocket.opened = [];
    vi.stubGlobal("WebSocket", ExampleSocket);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const file = new URL(`example-${index + 1}.ts`, folder);
    writeFileSync(file, code.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`));
    const outcome = await import(file.pathname).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(outcome).toBeUndefined();
    expect(api.calls.length + ExampleSocket.opened.length).toBeGreaterThan(0);
    expect(log).toHaveBeenCalled();
  });
});

test("the price stream example opens with the key in a header, not the URL, and prints each event", async () => {
  const example = examples.find((code) => code.includes("prices.stream("));
  if (!example) throw new Error("The README has no price stream example");
  vi.stubEnv("BROKERSOCKET_API_KEY", "bsk_example");
  ExampleSocket.opened = [];
  vi.stubGlobal("WebSocket", ExampleSocket);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const file = new URL("price-stream.ts", folder);
  writeFileSync(file, example.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`));
  await import(file.pathname);
  expect(ExampleSocket.opened.map((socket) => socket.url)).toEqual([
    "wss://api.brokersocket.com/v1/accounts/acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f/prices/stream?symbols=EURUSD,XAUUSD",
  ]);
  expect(ExampleSocket.opened[0]?.init.headers.Authorization).toBe("Bearer bsk_example");
  expect(log.mock.calls.map((call) => call[0])).toEqual(["watching", "EURUSD"]);
});

describe("the quickstart reports each outcome for what it is", () => {
  const quickstart = examples.find((code) => code.includes("orders.place(") && code.includes("switch (order.kind)"));
  const sent = { action: "deal", symbol: "EURUSD", type: "buy", volume: 0.01 };
  const mt5 = { retcode: 10009, retcode_name: "TRADE_RETCODE_DONE", deal: 771203455, order: 881402311, position: 0 };
  // [state, HTTP status, fields of the answer, the line the quickstart prints, whether it filled]
  const cases: Array<[string, number, Record<string, unknown>, string, boolean]> = [
    ["completed", 200, { result: mt5 }, "filled: deal", true],
    ["completed", 200, { result: { ...mt5, deal: 0 } }, "placed, not filled: order", false],
    ["partial", 200, { result: { ...mt5, retcode: 10010 } }, "filled: deal", true],
    ["placed", 200, { result: { ...mt5, retcode: 10008, deal: 0 } }, "placed, not filled: order", false],
    [
      "rejected",
      422,
      { result: { ...mt5, retcode: 10016, retcode_name: "TRADE_RETCODE_INVALID_STOPS" } },
      "rejected:",
      false,
    ],
    ["not_sent", 503, { result: { error: "busy", message: "..." } }, "not executed:", false],
    [
      "not_executed",
      409,
      { settlement: "evidence", result: { error: "not_executed", message: "..." } },
      "not executed:",
      false,
    ],
    [
      "executed",
      200,
      { settlement: "operator", result: { outcome: "executed", settled_by: "a", reason: "b" } },
      "executed, as settled by an owner or admin:",
      false,
    ],
    ["superseded", 200, { result: null }, "outcome not known yet:", false],
  ];
  // The symbol allows at least 0.02: the quickstart must use that, and leave the filling mode to it.
  const symbol = { name: "EURUSD", filling_modes: ["fok"], volume_min: 0.02, volume_step: 0.01 };

  test.each(cases)("%s, printing %s", async (state, status, extra, line, filled) => {
    if (!quickstart) throw new Error("The README has no quickstart with a switch on kind");
    const body = { request: "req_1", state, sent, message: "...", ...extra };
    // Three positions, two of them EURUSD buys: only the one with the order's ticket is the order's.
    const positions = [
      { ticket: 1, identifier: 1, symbol: "GBPUSD", type: "buy", volume: 0.05, magic: 0 },
      { ticket: 2, identifier: 2, symbol: "EURUSD", type: "buy", volume: 0.02, magic: 0 },
      { ticket: 881402311, identifier: 881402311, symbol: "EURUSD", type: "buy", volume: 0.02, magic: 0 },
    ];
    const api = mockApi((method, path) => {
      if (method === "POST" && path.endsWith("/orders")) return { status, body };
      if (method === "GET" && path.endsWith("/positions")) return { status: 200, body: positions };
      if (method === "GET" && path.endsWith("/symbols/EURUSD")) return { status: 200, body: symbol };
      return undefined;
    });
    vi.stubEnv("BROKERSOCKET_API_KEY", "bsk_example");
    vi.stubGlobal("fetch", api.fetch);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const file = new URL(`quickstart-${state}-${filled}.ts`, folder);
    writeFileSync(file, quickstart.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`));
    await import(file.pathname);
    expect(log.mock.calls.map((call) => call[0])).toContain(line);
    const placed = api.calls.find((call) => call.method === "POST" && call.path.endsWith("/orders"));
    expect(placed?.body).toEqual({ symbol: "EURUSD", type: "buy", volume: 0.02 });
    const closed = api.calls.filter((call) => call.method === "POST" && call.path.endsWith("/close"));
    // Only a filled order's own position is closed, its whole volume, the mode left to the symbol.
    expect(closed.map((call) => call.path.split("/").at(-2))).toEqual(filled ? ["881402311"] : []);
    for (const call of closed) expect(call.body).toEqual({ volume: 0.02 });
  });
});

const ORDER = 881402311;
let runs = 0;

/** Runs the quickstart against `account`, where the order fills with `result` and `tickets` are the open positions. */
async function runQuickstart(account: Record<string, unknown>, result: Record<string, unknown>, tickets: number[]) {
  const quickstart = examples.find((code) => code.includes("orders.place(") && code.includes("switch (order.kind)"));
  if (!quickstart) throw new Error("The README has no quickstart with a switch on kind");
  const platform = account.platform;
  const tradeResult = { retcode: 10009, retcode_name: "TRADE_RETCODE_DONE", deal: 771203455, ...result };
  const filled = { request: "req_1", state: "completed", sent: {}, message: "...", result: tradeResult };
  const api = mockApi((method, path) => {
    if (method === "GET" && /\/accounts\/[^/]+$/.test(path)) {
      return { status: 200, body: { id: "acc_1", login: 1, server: "Broker-Demo", status: "connected", ...account } };
    }
    if (method === "GET" && path.endsWith("/symbols/EURUSD")) {
      const fillingModes = { mt5: ["ioc"], mt4: [], ctrader: ["ioc"] }[String(platform)];
      return {
        status: 200,
        body: { name: "EURUSD", filling_modes: fillingModes, volume_min: 0.01, volume_step: 0.01 },
      };
    }
    if (method === "GET" && path.endsWith("/positions")) {
      const positions = tickets.map((ticket) => ({
        ticket,
        identifier: ticket,
        symbol: "EURUSD",
        type: "buy",
        volume: 0.01,
      }));
      return { status: 200, body: positions };
    }
    if (method === "POST") return { status: 200, body: filled };
    return undefined;
  });
  vi.stubEnv("BROKERSOCKET_API_KEY", "bsk_example");
  vi.stubGlobal("fetch", api.fetch);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  runs += 1;
  const file = new URL(`quickstart-run-${runs}.ts`, folder);
  writeFileSync(file, quickstart.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`));
  const outcome = await import(file.pathname).then(
    () => undefined,
    (error: unknown) => error,
  );
  const posted = api.calls.filter((call) => call.method === "POST");
  return { outcome, posted, printed: log.mock.calls.map((call) => call[0]) };
}

const demoHedging = { trade_mode: "demo", margin_mode: "hedging" };

// MT5 symbols decide the mode left out; MT4 has none; cTrader fills a market order ioc.
// [platform, result.position, the position's ticket]
test.each([
  ["mt5", 0, ORDER],
  ["mt4", 0, ORDER],
  ["ctrader", 512340001, 512340001],
])(
  "on an %s account the quickstart sends no type_filling, to place or to close",
  async (platform, position, ticket) => {
    const { posted, printed } = await runQuickstart({ platform, ...demoHedging }, { order: ORDER, position }, [ticket]);
    expect(printed).toContain("filled: deal");
    expect(posted.map((call) => call.path.split("/").slice(4).join("/"))).toEqual([
      "orders",
      `positions/${ticket}/close`,
    ]);
    expect(posted[0]?.body).toEqual({ symbol: "EURUSD", type: "buy", volume: 0.01 });
    expect(posted[1]?.body).toEqual({ volume: 0.01 });
  },
);

// [platform, result.position, the open tickets, the ticket the quickstart closes]
test.each<[string, number, number[], number | undefined]>([
  // MT5 gives no position ticket: a hedging position takes its opening order's ticket.
  ["mt5", 0, [ORDER - 7, ORDER], ORDER],
  ["mt4", 0, [ORDER, ORDER + 3], ORDER],
  // cTrader's position ids aren't its order ids: only result.position names the position.
  ["ctrader", 512340001, [512339876, ORDER, 512340001], 512340001],
  ["ctrader", 0, [512339876, ORDER], undefined],
])(
  "on %s with result.position %d the quickstart closes only the order's own position",
  async (platform, position, tickets, closes) => {
    const { outcome, posted } = await runQuickstart({ platform, ...demoHedging }, { order: ORDER, position }, tickets);
    expect(outcome).toBeUndefined();
    const closed = posted
      .filter((call) => call.path.endsWith("/close"))
      .map((call) => Number(call.path.split("/").at(-2)));
    expect(closed).toEqual(closes === undefined ? [] : [closes]);
  },
);

test.each([
  ["real", "hedging"],
  ["demo", "netting"],
  ["demo", null],
])("the quickstart refuses a %s %s account and sends nothing", async (trade_mode, margin_mode) => {
  const { outcome, posted } = await runQuickstart(
    { platform: "mt5", trade_mode, margin_mode },
    { order: ORDER, position: 0 },
    [ORDER],
  );
  expect(outcome).toBeInstanceOf(Error);
  expect(String(outcome)).toMatch(/Not a demo hedging account/);
  expect(posted).toEqual([]);
});

test("the quickstart throws filling_unavailable when the symbol can't decide a mode, and closes nothing", async () => {
  const quickstart = examples.find((code) => code.includes("orders.place(") && code.includes("switch (order.kind)"));
  if (!quickstart) throw new Error("The README has no quickstart with a switch on kind");
  const refusal = {
    error: "filling_unavailable",
    message: "EURUSD allows neither fok nor ioc under market execution.",
  };
  const api = mockApi((method, path) => {
    if (method === "GET" && /\/accounts\/[^/]+$/.test(path)) {
      return { status: 200, body: { platform: "mt5", trade_mode: "demo", margin_mode: "hedging" } };
    }
    if (method === "POST" && path.endsWith("/orders")) return { status: 422, body: refusal };
    return undefined;
  });
  vi.stubEnv("BROKERSOCKET_API_KEY", "bsk_example");
  vi.stubGlobal("fetch", api.fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const file = new URL("quickstart-filling-unavailable.ts", folder);
  writeFileSync(file, quickstart.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`));
  await expect(import(file.pathname)).rejects.toMatchObject({ name: "InvalidRequest", code: "filling_unavailable" });
  expect(api.calls.filter((call) => call.method === "POST").map((call) => call.path.split("/").at(-1))).toEqual([
    "orders",
  ]);
});

test("the README examples type-check against the package's types", () => {
  const files = examples.map((code, index) => {
    const file = new URL(`check-${index + 1}.ts`, folder).pathname;
    writeFileSync(file, `${code.replaceAll('from "brokersocket"', `from ${JSON.stringify(entry)}`)}\nexport {};\n`);
    return file;
  });
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    types: ["node"],
  });
  const problems = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  expect(problems).toEqual([]);
});

// Each of the API document's operations, and the method the README's call tables name for it. A new
// operation fails here until the README lists it.
const README_METHODS: Record<string, string> = {
  account: "acct.get()",
  pending_orders: "acct.orders.list()",
  place_order: "acct.orders.place(",
  check_order: "acct.orders.check(",
  cancel_order: "acct.orders.cancel(",
  modify_order: "acct.orders.modify(",
  positions: "acct.positions.list()",
  close_all_positions: "acct.positions.closeAll(",
  set_position_levels: "acct.positions.setLevels(",
  close_position: "acct.positions.close(",
  close_by: "acct.positions.closeBy(",
  request: "acct.requests.get(",
  symbols: "acct.symbols.list()",
  symbol: "acct.symbols.get(",
  tick: "acct.symbols.tick(",
  bars: "acct.symbols.bars(",
  history_deals: "acct.history.deals(",
  history_orders: "acct.history.orders(",
  kill_switch: "acct.killSwitch.get()",
  engage_kill_switch: "acct.killSwitch.engage(",
  lift_kill_switch: "acct.killSwitch.lift()",
  list_copiers: "client.copiers.list()",
  create_copier: "client.copiers.create(",
  preview_copier: "client.copiers.preview(",
  copier: "client.copiers.get(",
  update_copier: "client.copiers.update(",
  delete_copier: "client.copiers.delete(",
  engage_copier_kill_switch: "client.copiers.engageKillSwitch(",
  lift_copier_kill_switch: "client.copiers.liftKillSwitch(",
  add_follower: "client.copiers.addFollower(",
  change_follower: "client.copiers.changeFollower(",
  remove_follower: "client.copiers.removeFollower(",
  follower_symbols: "client.copiers.followerSymbols(",
  put_follower_symbols: "client.copiers.putFollowerSymbols(",
  rescan_follower_symbols: "client.copiers.rescanFollowerSymbols(",
  copier_status: "client.copiers.status(",
  copy_traces: "client.copiers.traces(",
  copy_trace: "client.copiers.trace(",
  copier_scorecard: "client.copiers.scorecard(",
  list_webhooks: "client.webhooks.list()",
  create_webhook: "client.webhooks.create(",
  webhook: "client.webhooks.get(",
  update_webhook: "client.webhooks.update(",
  delete_webhook: "client.webhooks.delete(",
  rotate_webhook_secret: "client.webhooks.rotateSecret(",
  pause_webhook: "client.webhooks.pause(",
  resume_webhook: "client.webhooks.resume(",
  test_webhook: "client.webhooks.test(",
  webhook_deliveries: "client.webhooks.deliveries(",
  webhook_delivery: "client.webhooks.delivery(",
  replay_webhook_delivery: "client.webhooks.replayDelivery(",
  retry_webhook_delivery: "client.webhooks.retryDelivery(",
  list_rules: "client.rules.list(",
  create_rule: "client.rules.create(",
  preview_rule: "client.rules.preview(",
  rule_status: "client.rules.status(",
  rule: "client.rules.get(",
  update_rule: "client.rules.update(",
  delete_rule: "client.rules.delete(",
  lift_rule_lock: "client.rules.liftLock(",
  list_rule_presets: "client.rules.presets()",
  apply_rule_preset: "client.rules.applyPreset(",
  clone_rules: "client.rules.clone(",
  list_rule_executions: "client.rules.executions(",
  rule_execution: "client.rules.execution(",
  list_journal_trades: "client.journal.trades(",
  journal_trade: "client.journal.trade(",
  update_journal_trade: "client.journal.updateTrade(",
  journal_stats: "client.journal.stats(",
  list_journal_playbooks: "client.journal.playbooks()",
  list_journal_tags: "client.journal.tags()",
  journal_day: "client.journal.day(",
  update_journal_day: "client.journal.updateDay(",
  list_hosted_eas: "client.hostedEas.list()",
  get_hosted_ea: "client.hostedEas.get(",
  get_hosted_ea_logs: "client.hostedEas.logs(",
  create_ea_compile_url: "client.hostedEas.createCompileUrl(",
  create_ea_upload_url: "client.hostedEas.createUploadUrl(",
  attach_hosted_ea: "client.hostedEas.attach(",
  replace_hosted_ea: "client.hostedEas.replace(",
  rollback_hosted_ea: "client.hostedEas.rollback(",
  update_hosted_ea_urls: "client.hostedEas.updateUrls(",
  delete_hosted_ea: "client.hostedEas.delete(",
  attach_hosted_ea_chart: "client.hostedEas.attachChart(",
  update_hosted_ea_chart: "client.hostedEas.updateChart(",
  delete_hosted_ea_chart: "client.hostedEas.deleteChart(",
  update_hosted_ea_auto_trading: "client.hostedEas.updateAutoTrading(",
  control_hosted_ea: "client.hostedEas.control(",
  list_hosted_ea_data_files: "client.hostedEas.dataFiles(",
  commit_hosted_ea_data_file: "client.hostedEas.commitDataFile(",
  read_hosted_ea_data_file: "client.hostedEas.readDataFile(",
  delete_hosted_ea_data_file: "client.hostedEas.deleteDataFile(",
};

test("the README's call tables name a method for every operation in the API document, and count them", () => {
  const document = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as {
    paths: Record<string, Record<string, { operationId: string }>>;
  };
  const operations = Object.values(document.paths).flatMap((item) =>
    Object.entries(item)
      .filter(([method]) => ["get", "post", "put", "patch", "delete"].includes(method))
      .map(([, operation]) => operation.operationId),
  );
  const tables = readme.slice(readme.indexOf("## Every call"), readme.indexOf("### Positions, bars and history"));
  expect(Object.keys(README_METHODS).sort()).toEqual([...operations].sort());
  expect(operations.filter((id) => !tables.includes(`\`${README_METHODS[id]}`))).toEqual([]);
  expect(tables).toContain(`all ${operations.length} operations`);
});
