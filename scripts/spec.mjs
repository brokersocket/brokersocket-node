// Compares a copy of the published OpenAPI document with the committed snapshot, as parsed JSON (the
// published document is minified and writes whole numbers without a decimal point, so bytes differ).
//
//   node scripts/spec.mjs compare <live.json>   exit 0 when the same; else print a Markdown report, exit 1
//   node scripts/spec.mjs update <live.json>    replace openapi.json with the live document
//
// Exit 2 means there was nothing to compare: a file is missing or isn't JSON, or a document isn't the
// API document (no operations, an operation without an id, no error table). The daily job fails on
// that instead of reporting it as a change.
//
// The report covers every operation (account, Trade copier, webhook and rules calls alike), the schemas, and
// the x-brokersocket error codes and retcodes, which a general OpenAPI diff doesn't read.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

class DocumentError extends Error {}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof DocumentError ? error.message : error);
  process.exitCode = 2;
}

function main([command, livePath]) {
  if (!["compare", "update"].includes(command) || !livePath) {
    console.error("usage: node scripts/spec.mjs compare|update <live.json>");
    return 2;
  }
  const snapshotPath = fileURLToPath(new URL("../openapi.json", import.meta.url));
  const live = load(livePath);

  if (command === "update") {
    writeFileSync(snapshotPath, `${JSON.stringify(live, null, 2)}\n`);
    console.log("Updated openapi.json.");
    return 0;
  }

  const snapshot = load(snapshotPath);
  if (isDeepStrictEqual(live, snapshot)) {
    console.log(`The published document matches openapi.json (${countLine(live, snapshot)}).`);
    return 0;
  }
  console.log(report(snapshot, live));
  return 1;
}

function load(path) {
  let document;
  try {
    document = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DocumentError(`${path}: ${error.message}`);
  }
  const problem = invalid(document);
  if (problem) throw new DocumentError(`${path} is not the API document: ${problem}`);
  return document;
}

function invalid(document) {
  if (typeof document?.openapi !== "string" || !document.openapi.startsWith("3.")) return "no OpenAPI 3 version";
  const extension = document["x-brokersocket"];
  if (!Array.isArray(extension?.errors) || !Array.isArray(extension?.retcodes)) {
    return "no x-brokersocket errors and retcodes";
  }
  const ids = new Set();
  const list = operations(document);
  for (const { id, key } of list) {
    if (typeof id !== "string" || id === "") return `${key} has no operationId`;
    if (ids.has(id)) return `operationId ${id} is used twice`;
    ids.add(id);
  }
  return list.length === 0 ? "no operations" : null;
}

/** Every operation, with its path item's shared parameters, which are part of the call too. */
function operations(document) {
  const list = [];
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item?.[method];
      if (!operation) continue;
      list.push({
        id: operation.operationId,
        key: `${method.toUpperCase()} ${path}`,
        area: area(path),
        operation: { ...operation, "path parameters": item.parameters },
      });
    }
  }
  return list;
}

/** The part of the API a path belongs to: accounts, copiers, webhooks, rules. */
function area(path) {
  const parts = path.split("/").filter(Boolean);
  return (/^v\d+$/.test(parts[0] ?? "") ? parts[1] : parts[0]) ?? "/";
}

function countLine(document, before) {
  const list = operations(document);
  const areas = new Map();
  for (const { area } of list) areas.set(area, (areas.get(area) ?? 0) + 1);
  const parts = [...areas].map(([name, count]) => `${name} ${count}`).join(", ");
  const previous = operations(before).length;
  const was = previous === list.length ? "" : ` (the snapshot has ${previous})`;
  return `${list.length} operations${was}: ${parts}`;
}

function report(before, after) {
  const lines = ["### Operations", "", `${countLine(after, before)}.`, ""];
  const older = new Map(operations(before).map((entry) => [entry.id, entry]));
  const newer = new Map(operations(after).map((entry) => [entry.id, entry]));
  for (const [id, entry] of newer) {
    if (!older.has(id)) lines.push(`- added \`${id}\`: ${entry.key}`);
  }
  for (const [id, entry] of older) {
    const now = newer.get(id);
    if (!now) {
      lines.push(`- removed \`${id}\`: ${entry.key}`);
      continue;
    }
    if (now.key !== entry.key) lines.push(`- moved \`${id}\`: ${entry.key} -> ${now.key}`);
    const fields = changedKeys(entry.operation, now.operation);
    if (fields.length > 0) lines.push(`- changed \`${id}\` (${now.key}): ${fields.join(", ")}`);
  }
  lines.push("");

  const schemas = changedEntries(before.components?.schemas, after.components?.schemas);
  if (schemas.length > 0) lines.push("### Schemas", "", ...schemas, "");

  const elsewhere = [
    ...changedKeys(before, after).filter((key) => !["paths", "components", "x-brokersocket"].includes(key)),
    ...changedKeys(before.components, after.components)
      .filter((key) => key !== "schemas")
      .map((key) => `components.${key}`),
  ];
  if (elsewhere.length > 0) lines.push(`Also changed: ${elsewhere.join(", ")}.`, "");

  lines.push(extensionDiff(before["x-brokersocket"], after["x-brokersocket"]));
  return lines.join("\n");
}

function changedKeys(before = {}, after = {}) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => !isDeepStrictEqual(before[key], after[key])).sort();
}

function changedEntries(before = {}, after = {}) {
  return changedKeys(before, after).map((name) => {
    if (!(name in before)) return `- added \`${name}\``;
    if (!(name in after)) return `- removed \`${name}\``;
    return `- changed \`${name}\``;
  });
}

/** What changed in the error codes and retcodes, which a general OpenAPI diff doesn't read. */
function extensionDiff(before, after) {
  const lines = ["### x-brokersocket", ""];
  const byKey = (list, key) => new Map((list ?? []).map((item) => [item[key], item]));
  const compare = (label, oldList, newList, key, fields) => {
    const older = byKey(oldList, key);
    const newer = byKey(newList, key);
    for (const [id, item] of newer) {
      if (!older.has(id)) lines.push(`- ${label} added: \`${id}\` ${JSON.stringify(item)}`);
    }
    for (const [id, item] of older) {
      const now = newer.get(id);
      if (!now) {
        lines.push(`- ${label} removed: \`${id}\``);
        continue;
      }
      for (const field of fields) {
        if (!isDeepStrictEqual(item[field], now[field])) {
          lines.push(`- ${label} \`${id}\`: ${field} ${JSON.stringify(item[field])} -> ${JSON.stringify(now[field])}`);
        }
      }
    }
  };
  compare("Error code", before.errors, after.errors, "code", ["status", "from", "meaning"]);
  compare("Retcode", before.retcodes, after.retcodes, "code", ["name", "message"]);
  const known = new Set(["errors", "retcodes"]);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!known.has(key) && !isDeepStrictEqual(before[key], after[key])) lines.push(`- \`${key}\` changed`);
  }
  if (lines.length === 2) lines.push("No changes.");
  return lines.join("\n");
}
