// The Hosted EA helpers, which send files to the compile and upload services: what each service gets,
// what stops them, and that the API key, the grants and the download links stay where they belong.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  APIConnectionError,
  APIError,
  AuthenticationError,
  Brokersocket,
  BrokersocketError,
  type EaCompileInput,
  type EaCompileUrl,
  type EaFileToUpload,
  InvalidRequest,
  NotFound,
  RateLimited,
  Unavailable,
} from "../src/index.js";
import { ACCOUNT_ID, API_KEY, FakeClock, type Scripted, ScriptedFetch } from "./support/fakes.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");
const ok = (body: unknown): Scripted => ({ answer: { respond: { status: 200, body } } });
const refusal = (status: number, error: string, extra: { headers?: Record<string, string>; body?: object } = {}) =>
  ({
    answer: {
      respond: {
        status,
        body: { error, message: "...", ...extra.body },
        ...(extra.headers ? { headers: extra.headers } : {}),
      },
    },
  }) satisfies Scripted;

function client(script: Scripted[]) {
  const clock = new FakeClock();
  const fake = new ScriptedFetch(script, clock);
  return { client: new Brokersocket({ apiKey: API_KEY, fetch: fake.fetch, clock, random: () => 0.5 }), fake };
}

// Not UTF-8, so a file that was ever text would not survive.
const EXPERT = new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x0a]);
const INDICATOR = bytes("indicator");
const FILES: EaFileToUpload[] = [
  { name: "Grid.ex5", kind: "expert", content: EXPERT },
  { name: "Bands.ex5", kind: "indicator", content: INDICATOR },
];
const UPLOAD = "0195f1e2-a3b4-7c8d-9e0f-1a2b3c4d5e6f";
const GRANTS = {
  upload: UPLOAD,
  url: "https://uploads.example.com",
  expires_at: "2026-12-26T14:20:00Z",
  files: [
    { name: "Grid.ex5", grant: "grant-one" },
    { name: "Bands.ex5", grant: "grant-two" },
  ],
};
const clean = (content: Uint8Array) => ({ status: "clean", sha256: sha256(content) });

const DOWNLOAD_URL = "https://compile.example.com/d/secret-download-token";
const GRANT: EaCompileUrl = {
  compile_url: "https://compile.example.com/v1/compile",
  grant: "compile-grant",
  platform: "mt5",
  entry_file: null,
  expires_at: "2026-12-26T14:05:00Z",
};
const SOURCES = [{ name: "Experts/TrendBot.mq5", content: bytes("int OnInit() { return 0; }") }];
const COMPILED = {
  status: "compiled",
  file: "TrendBot.ex5",
  entry_file: "Experts/TrendBot.mq5",
  errors: 0,
  warnings: 0,
  diagnostics: [],
  compile_ms: 1240,
  dll_import: false,
  size: 5,
  sha256: sha256(EXPERT),
  download_url: DOWNLOAD_URL,
  expires_at: "2026-12-26T14:05:00Z",
};

describe("uploadFiles", () => {
  test("asks for grants, then sends each file with its own, in order", async () => {
    const { client: made, fake } = client([ok(GRANTS), ok(clean(EXPERT)), ok(clean(INDICATOR))]);
    const uploaded = await made.hostedEas.uploadFiles(ACCOUNT_ID, FILES);

    const [asked, ...puts] = fake.sent;
    expect(asked?.url).toBe(`https://api.brokersocket.com/v1/ea/accounts/${ACCOUNT_ID}/uploads`);
    expect(JSON.parse(asked?.body ?? "")).toEqual({
      files: [
        { name: "Grid.ex5", kind: "expert", size: 5, sha256: sha256(EXPERT) },
        { name: "Bands.ex5", kind: "indicator", size: 9, sha256: sha256(INDICATOR) },
      ],
    });
    expect(puts.map((put) => [put.method, put.url, put.headers.authorization, put.rawBody])).toEqual([
      ["PUT", "https://uploads.example.com/v1/files", "Bearer grant-one", EXPERT],
      ["PUT", "https://uploads.example.com/v1/files", "Bearer grant-two", INDICATOR],
    ]);
    // `files` has nothing but what attach and replace take: the API refuses a field it doesn't know.
    expect(uploaded).toEqual({
      upload: UPLOAD,
      expires_at: GRANTS.expires_at,
      files: [
        { name: "Grid.ex5", size: 5, sha256: sha256(EXPERT) },
        { name: "Bands.ex5", size: 9, sha256: sha256(INDICATOR) },
      ],
      scans: [clean(EXPERT), clean(INDICATOR)],
    });
  });

  test("a file that is refused stops those after it", async () => {
    const { client: made, fake } = client([ok(GRANTS), refusal(422, "malware"), ok(clean(INDICATOR))]);
    const error = await made.hostedEas.uploadFiles(ACCOUNT_ID, FILES).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.code).toBe("malware");
    expect(fake.sent).toHaveLength(2);
  });

  test("a busy upload service is RateLimited with its wait, and the file is not sent again", async () => {
    const busy = refusal(503, "busy", { headers: { "retry-after": "5" } });
    const { client: made, fake } = client([ok(GRANTS), busy, ok(clean(EXPERT))]);
    const error = await made.hostedEas.uploadFiles(ACCOUNT_ID, FILES).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error.retryAfter).toBe(5);
    expect(fake.sent).toHaveLength(2);
  });

  test("a lost answer to a file is raised, and the file is not sent again", async () => {
    const { client: made, fake } = client([ok(GRANTS), { answer: { fail: "after_write" } }, ok(clean(EXPERT))]);
    await expect(made.hostedEas.uploadFiles(ACCOUNT_ID, FILES)).rejects.toThrow(APIConnectionError);
    expect(fake.sent).toHaveLength(2);
  });

  test("a scanner that is down is Unavailable", async () => {
    const { client: made } = client([ok(GRANTS), refusal(503, "scanner_unavailable")]);
    await expect(made.hostedEas.uploadFiles(ACCOUNT_ID, FILES)).rejects.toThrow(Unavailable);
  });

  test("a grant a header can't carry stops every file, without being shown", async () => {
    const files = [GRANTS.files[0], { name: "Bands.ex5", grant: "secret\r\ngrant" }];
    const { client: made, fake } = client([ok({ ...GRANTS, files })]);
    const error = await made.hostedEas.uploadFiles(ACCOUNT_ID, FILES).catch((e) => e);
    expect(error).toBeInstanceOf(BrokersocketError);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain("secret");
    expect(fake.sent).toHaveLength(1);
  });

  test("files that can't be sent are refused before anything is", async () => {
    const { client: made, fake } = client([]);
    const upload = (files: unknown) => made.hostedEas.uploadFiles(ACCOUNT_ID, files as EaFileToUpload[]);
    await expect(upload([])).rejects.toThrow(TypeError);
    await expect(upload([{ name: "", kind: "expert", content: EXPERT }])).rejects.toThrow(TypeError);
    const error = await upload([{ name: "a.ex5", kind: "expert", content: "my source" }]).catch((e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).not.toContain("my source");
    expect(fake.sent).toHaveLength(0);
  });
});

describe("compile", () => {
  test("with a platform, asks for a grant and compiles with it", async () => {
    const { client: made, fake } = client([ok(GRANT), ok(COMPILED)]);
    const result = await made.hostedEas.compile({ sources: SOURCES, platform: "mt5" });
    expect(result).toEqual(COMPILED);
    expect(fake.sent.map((s) => [s.method, s.url, s.headers.authorization])).toEqual([
      ["POST", "https://api.brokersocket.com/v1/ea/compile-url", `Bearer ${API_KEY}`],
      ["POST", GRANT.compile_url, "Bearer compile-grant"],
    ]);
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual({ platform: "mt5" });
  });

  test("a grant is used again without asking for another, and errors in the source are an answer", async () => {
    const failed = {
      status: "failed",
      entry_file: "Experts/TrendBot.mq5",
      errors: 1,
      warnings: 0,
      diagnostics: [
        { file: "Experts/TrendBot.mq5", line: 7, column: 10, severity: "error", code: 106, message: "undeclared" },
      ],
      compile_ms: 400,
    };
    const { client: made, fake } = client([ok(failed), ok(COMPILED)]);
    await expect(made.hostedEas.compile({ sources: SOURCES, grant: GRANT })).resolves.toEqual(failed);
    await expect(made.hostedEas.compile({ sources: SOURCES, grant: GRANT })).resolves.toEqual(COMPILED);
    expect(fake.sent.map((s) => s.url)).toEqual([GRANT.compile_url, GRANT.compile_url]);
  });

  test("several programs and none named is InvalidRequest, with the choices in its body", async () => {
    const entries = ["Experts/A.mq5", "Experts/B.mq5"];
    const { client: made } = client([refusal(422, "entry_required", { body: { entries } })]);
    const error = await made.hostedEas.compile({ sources: SOURCES, grant: GRANT }).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.body.entries).toEqual(entries);
  });

  test("an old grant is AuthenticationError", async () => {
    const { client: made } = client([refusal(401, "expired_grant")]);
    await expect(made.hostedEas.compile({ sources: SOURCES, grant: GRANT })).rejects.toThrow(AuthenticationError);
  });

  test.each([
    ["429 busy", refusal(429, "busy", { headers: { "retry-after": "5" } }), RateLimited],
    ["503 compiler_unavailable", refusal(503, "compiler_unavailable"), Unavailable],
    ["a lost answer", { answer: { fail: "after_write" } } satisfies Scripted, APIConnectionError],
  ])("%s is raised, and the source is not sent again", async (_label, answer, errorClass) => {
    const { client: made, fake } = client([answer, ok(COMPILED)]);
    await expect(made.hostedEas.compile({ sources: SOURCES, grant: GRANT })).rejects.toThrow(errorClass);
    expect(fake.sent).toHaveLength(1);
  });

  test("bad arguments are refused before anything is sent", async () => {
    const { client: made, fake } = client([]);
    for (const input of [
      { sources: SOURCES },
      { sources: SOURCES, platform: "mt5", grant: GRANT },
      { sources: [], platform: "mt5" },
      { sources: SOURCES, grant: GRANT.grant },
      { sources: SOURCES, grant: { ...GRANT, compile_url: "not a url" } },
    ]) {
      await expect(made.hostedEas.compile(input as unknown as EaCompileInput)).rejects.toThrow(TypeError);
    }
    const grant = { ...GRANT, grant: "secret grant" };
    const error = await made.hostedEas.compile({ sources: SOURCES, grant }).catch((e) => e);
    expect(error).toBeInstanceOf(BrokersocketError);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain("secret");
    expect(fake.sent).toHaveLength(0);
  });
});

describe("downloadCompiled", () => {
  const program: Scripted = { answer: { respond: { status: 200, base64: Buffer.from(EXPERT).toString("base64") } } };

  test("returns the program's bytes, with no credential sent, and is retried like a read", async () => {
    const { client: made, fake } = client([refusal(503, "unavailable"), program]);
    await expect(made.hostedEas.downloadCompiled(DOWNLOAD_URL)).resolves.toEqual(EXPERT);
    expect(fake.sent.map((s) => [s.method, s.url])).toEqual([
      ["GET", DOWNLOAD_URL],
      ["GET", DOWNLOAD_URL],
    ]);
    for (const sent of fake.sent) expect(sent.headers.authorization).toBeUndefined();
  });

  test("a link that has expired is NotFound", async () => {
    const { client: made } = client([refusal(404, "not_found")]);
    await expect(made.hostedEas.downloadCompiled(DOWNLOAD_URL)).rejects.toThrow(NotFound);
  });

  test("an error never shows the link, even when the fetch's own error does", async () => {
    const answer = () => Promise.reject(new TypeError(`error sending request for url (${DOWNLOAD_URL})`));
    const { client: made } = client([{ answer }]);
    const error = await made.hostedEas.downloadCompiled(DOWNLOAD_URL, { maxRetries: 0 }).catch((e) => e);
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain("secret-download-token");
  });

  test.each([
    ["a path", "/d/secret-token"],
    ["another scheme", "file:///secret-token"],
    ["a URL with a password", "https://user:secret-token@compile.example.com/d/1"],
    ["not a string", { url: "secret-token" }],
  ])("%s is refused without showing it, and nothing is sent", async (_label, url) => {
    const { client: made, fake } = client([]);
    const error = await made.hostedEas.downloadCompiled(url as string).catch((e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(inspect(error, { showHidden: true, depth: 5 })).not.toContain("secret-token");
    expect(fake.sent).toHaveLength(0);
  });
});

describe("over real sockets, through the runtime's own fetch", () => {
  interface Received {
    line: string;
    /** As they came: names and values in turn, repeats included. */
    rawHeaders: string[];
    body: Buffer;
  }
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
  });

  /** One server as the API and both services; `answer` gives each request's answer. */
  async function listen(
    answer: (line: string, origin: string) => { status?: number; headers?: Record<string, string>; body: unknown },
  ) {
    const received: Received[] = [];
    let origin = "";
    const created = createServer(async (request: IncomingMessage, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const line = `${request.method} ${request.url}`;
      received.push({ line, rawHeaders: request.rawHeaders, body: Buffer.concat(chunks) });
      const { status = 200, headers = {}, body } = answer(line, origin);
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(body instanceof Uint8Array ? body : JSON.stringify(body));
    });
    server = created;
    await new Promise<void>((resolve) => created.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(created.address() as AddressInfo).port}`;
    return { received, client: new Brokersocket({ apiKey: API_KEY, baseUrl: origin, clock: new FakeClock() }), origin };
  }

  /** Every value of a header, in the order it came. */
  function header(request: Received | undefined, name: string): string[] {
    const raw = request?.rawHeaders ?? [];
    return raw.filter((_value, i) => i % 2 === 1 && raw[i - 1]?.toLowerCase() === name);
  }

  function expectNoApiKey(requests: Received[]) {
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.rawHeaders.join("\n")).not.toContain(API_KEY);
      expect(request.body.includes(API_KEY)).toBe(false);
      expect(header(request, "user-agent")).toEqual([expect.stringMatching(/^brokersocket-node\//)]);
    }
  }

  test("a file arrives whole with one exact Content-Length, an empty one too", async () => {
    const { client: made, received } = await listen((line, url) =>
      line.startsWith("PUT ") ? { body: { status: "clean", sha256: "..." } } : { body: { ...GRANTS, url } },
    );
    await made.hostedEas.uploadFiles(ACCOUNT_ID, [
      { name: "Grid.ex5", kind: "expert", content: EXPERT },
      { name: "Empty.ex5", kind: "indicator", content: new Uint8Array() },
    ]);
    const puts = received.slice(1);
    expect(puts.map((put) => put.line)).toEqual(["PUT /v1/files", "PUT /v1/files"]);
    expect(puts.map((put) => header(put, "content-length"))).toEqual([["5"], ["0"]]);
    expect(puts.map((put) => header(put, "transfer-encoding"))).toEqual([[], []]);
    expect(puts.map((put) => header(put, "content-type"))).toEqual([
      ["application/octet-stream"],
      ["application/octet-stream"],
    ]);
    expect(puts.map((put) => header(put, "authorization"))).toEqual([["Bearer grant-one"], ["Bearer grant-two"]]);
    expect(puts.map((put) => new Uint8Array(put.body))).toEqual([EXPERT, new Uint8Array()]);
    expectNoApiKey(puts);
  });

  test("source arrives as a form, each file under its relative path, with the entry file", async () => {
    const { client: made, received } = await listen((line, origin) =>
      line === "POST /v1/compile" ? { body: COMPILED } : { body: { ...GRANT, compile_url: `${origin}/v1/compile` } },
    );
    await made.hostedEas.compile({
      sources: [...SOURCES, { name: "Include/Risk.mqh", content: EXPERT }],
      entry_file: "Experts/TrendBot.mq5",
      platform: "mt5",
    });
    const [posted] = received.slice(1);
    expect(header(posted, "content-length")).toEqual([String(posted?.body.length)]);
    const raw = posted?.body.toString("latin1") ?? "";
    expect([...raw.matchAll(/name="source"; filename="([^"]*)"/g)].map((match) => match[1])).toEqual([
      "Experts/TrendBot.mq5",
      "Include/Risk.mqh",
    ]);
    const form = await new Response(posted?.body, {
      headers: { "content-type": header(posted, "content-type").join() },
    }).formData();
    const parts = await Promise.all(form.getAll("source").map((part) => (part as File).bytes()));
    expect(parts).toEqual([SOURCES[0]?.content, EXPERT]);
    expect(form.get("entry_file")).toBe("Experts/TrendBot.mq5");
    expectNoApiKey(received.slice(1));
  });

  test("a download sends no Authorization, and a redirect is not followed", async () => {
    const {
      client: made,
      received,
      origin,
    } = await listen((line, url) =>
      line === "GET /d/moved"
        ? { status: 302, headers: { location: `${url}/d/elsewhere` }, body: {} }
        : { headers: { "content-type": "application/octet-stream" }, body: EXPERT },
    );
    await expect(made.hostedEas.downloadCompiled(`${origin}/d/1`)).resolves.toEqual(EXPERT);
    const error = await made.hostedEas.downloadCompiled(`${origin}/d/moved`, { maxRetries: 0 }).catch((e) => e);
    expect(error).toBeInstanceOf(APIError);
    expect(error.status).toBe(302);
    expect(received.map((request) => request.line)).toEqual(["GET /d/1", "GET /d/moved"]);
    expect(received.flatMap((request) => header(request, "authorization"))).toEqual([]);
    expectNoApiKey(received);
  });
});
