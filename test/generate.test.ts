// The generator against small documents: which enums it opens, and what its tables say.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, test } from "vitest";

interface Generated {
  schema: string;
  tables: string;
}
const { generate } = (await import(new URL("../scripts/generate.mjs", import.meta.url).href)) as {
  generate: (document: unknown) => Promise<Generated>;
};

const folder = mkdtempSync(join(tmpdir(), "brokersocket-generate-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** A document with one account call and one copier call, both taking and answering `schemas`' shapes. */
function documentWith(schemas: Record<string, unknown>, paths: Record<string, unknown> = {}) {
  return {
    openapi: "3.1.0",
    info: { title: "Fixture", version: "1" },
    paths: {
      "/v1/accounts/{account}/things": {
        parameters: [{ name: "account", in: "path", required: true, schema: { type: "string" } }],
        post: {
          operationId: "make_thing",
          parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" } }],
          requestBody: { required: true, ...json(ref("Outer")) },
          responses: {
            "200": { description: "The thing.", ...json(ref("Outer")) },
            "422": {
              description: "- `invalid_request`: Not a thing.\n- `not_supported_on_mt4`: Not on MT4.",
              content: { "application/json": { schema: ref("Refusal"), examples: { invalid_request: {} } } },
            },
            "503": {
              description: "- `account_not_connected`, with `kill_switch`: engaged anyway.",
              ...json(ref("Refusal")),
            },
          },
        },
      },
      "/v1/copiers/{copier}": {
        get: {
          operationId: "copier",
          parameters: [{ name: "copier", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "The copier.", ...json(ref("Delivery")) },
            "404": { description: "- `not_found`: No such copier.", ...json(ref("Refusal")) },
            "409": {
              description: "Refused.",
              content: { "application/json": { schema: ref("Refusal"), examples: { endpoint_paused: {} } } },
            },
          },
        },
      },
      ...paths,
    },
    components: {
      schemas: {
        Refusal: { type: "object", required: ["error"], properties: { error: { type: "string" } } },
        RequestState: { type: "string", enum: ["pending", "completed"] },
        Delivery: {
          type: "object",
          required: ["max_attempts"],
          properties: { max_attempts: { type: "integer", enum: [1, 8] } },
        },
        ...schemas,
      },
    },
    "x-brokersocket": {
      errors: [
        { code: "invalid_request", status: 422 },
        { code: "not_supported_on_mt4", status: 422 },
        { code: "account_not_connected", status: 503 },
      ],
      retcodes: [],
    },
  };
}

// `Outer` has no enum of its own, only through `Inner`: it is shared by a request and an answer.
const NESTED = {
  Outer: { type: "object", required: ["inner"], properties: { inner: ref("Inner") } },
  Inner: {
    type: "object",
    required: ["kind", "kinds"],
    properties: {
      kind: { type: "string", enum: ["a", "b"] },
      kinds: { type: "array", items: { type: "string", enum: ["a", "b"] } },
    },
  },
};

/** The diagnostics from compiling the generated schema with `checks` written against it. */
function compile(schema: string, checks: string): string[] {
  const dir = mkdtempSync(join(folder, "case-"));
  writeFileSync(join(dir, "schema.ts"), schema);
  writeFileSync(join(dir, "checks.ts"), `import type { components, operations } from "./schema.js";\n${checks}`);
  const program = ts.createProgram([join(dir, "checks.ts")], {
    strict: true,
    noEmit: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    types: [],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
}

describe("enums", () => {
  test("an answer is open through a shared schema with no enum of its own; the request stays closed", async () => {
    const { schema } = await generate(documentWith(NESTED));
    const checks = `
type Answer = operations["make_thing"]["responses"][200]["content"]["application/json"];
type Body = operations["make_thing"]["requestBody"]["content"]["application/json"];
const later: Answer["inner"]["kind"] = "added_later";
const laterInList: Answer["inner"]["kinds"][number] = "added_later";
const known: Body["inner"]["kind"] = "a";
// @ts-expect-error: a request's enum is closed.
const typo: Body["inner"]["kind"] = "c";
// @ts-expect-error: a request's enum is closed, in an array too.
const typoInList: Body["inner"]["kinds"][number] = "c";
// The closed names stay the request shapes.
const named: components["schemas"]["Inner"]["kind"] = "a";
// @ts-expect-error: the named schema is the closed one.
const namedTypo: components["schemas"]["Inner"]["kind"] = "c";
export { later, laterInList, known, typo, typoInList, named, namedTypo };
`;
    expect(compile(schema, checks)).toEqual([]);
    expect(schema).toContain("OuterOpen");
    expect(schema).toContain("InnerOpen");
  });

  test("a number enum in an answer opens to more numbers, not to strings", async () => {
    const { schema } = await generate(documentWith(NESTED));
    const checks = `
type Delivery = components["schemas"]["Delivery"];
const more: Delivery["max_attempts"] = 3;
// @ts-expect-error: a number enum doesn't take strings.
const text: Delivery["max_attempts"] = "8";
export { more, text };
`;
    expect(compile(schema, checks)).toEqual([]);
  });

  test("an answer enum of another kind of value is refused", async () => {
    const schemas = { ...NESTED, Delivery: { type: "object", properties: { on: { type: "boolean", enum: [true] } } } };
    await expect(generate(documentWith(schemas))).rejects.toThrow(/only strings and numbers/);
  });
});

describe("tables", () => {
  const operationsIn = (tables: string) => {
    const match = tables.match(/export const OPERATIONS = ([\s\S]*?) as const;/);
    return JSON.parse(match?.[1] ?? "null") as {
      operationId: string;
      keyed: boolean;
      codes: string[];
      refusals: Record<string, string[]>;
    }[];
  };

  test("refusal codes come from examples and from `- code:` lines, digits included", async () => {
    const { tables } = await generate(documentWith(NESTED));
    const [account, copier] = operationsIn(tables);
    // `kill_switch` is mentioned in a line, not listed: it is not a code.
    expect(account?.refusals).toEqual({
      "422": ["invalid_request", "not_supported_on_mt4"],
      "503": ["account_not_connected"],
    });
    expect(account?.codes).toEqual(["account_not_connected", "invalid_request", "not_supported_on_mt4"]);
    expect(account?.keyed).toBe(true);
    expect(copier?.refusals).toEqual({ "404": ["not_found"], "409": ["endpoint_paused"] });
    expect(copier?.codes).toEqual([]);
    expect(copier?.keyed).toBe(false);
  });

  test("an account operation's codes must be in x-brokersocket.errors, under their own status", async () => {
    const document = documentWith(NESTED);
    document["x-brokersocket"].errors[2] = { code: "account_not_connected", status: 422 };
    await expect(generate(document)).rejects.toThrow(/make_thing documents account_not_connected as 503/);
  });

  test("an account operation may document invalid_request under 400 as well as 422", async () => {
    const document = documentWith(NESTED);
    const responses = (
      document.paths["/v1/accounts/{account}/things"] as {
        post: { responses: Record<string, unknown> };
      }
    ).post.responses;
    responses["400"] = {
      description: "- `invalid_request`: The ticket in the path is not a whole number.",
      content: { "application/json": { schema: ref("Refusal"), examples: { invalid_request: {} } } },
    };
    const [account] = operationsIn((await generate(document)).tables);
    expect(account?.refusals).toEqual({
      "400": ["invalid_request"],
      "422": ["invalid_request", "not_supported_on_mt4"],
      "503": ["account_not_connected"],
    });
    expect(account?.codes).toEqual(["account_not_connected", "invalid_request", "not_supported_on_mt4"]);
  });

  test("the workspace calls' codes are collected for their own table", async () => {
    const { tables } = await generate(documentWith(NESTED));
    expect(tables).toContain('CONTROL_ERROR_CODES = [\n  "endpoint_paused",\n  "not_found"\n] as const;');
  });

  test("an account operation documenting a code x-brokersocket lacks is refused", async () => {
    const document = documentWith(NESTED);
    document["x-brokersocket"].errors = document["x-brokersocket"].errors.filter(
      (e) => e.code !== "not_supported_on_mt4",
    );
    await expect(generate(document)).rejects.toThrow(/not_supported_on_mt4, which x-brokersocket.errors lacks/);
  });
});
