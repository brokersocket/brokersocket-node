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
      const route = routes.find((r) => r.method === method && r.pattern.test(url.pathname));
      if (url.origin !== "https://api.brokersocket.com" || !route) {
        return Response.json({ error: "no_such_route", message: `${method} ${url.pathname}` }, { status: 404 });
      }
      return respond(answer?.(method, url.pathname, sent) ?? successExample(route.operation));
    },
  };
}
