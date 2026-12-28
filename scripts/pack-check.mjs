// Packs the package, installs the tarball into an empty project, and imports it there, in both
// JavaScript and TypeScript. Run with the Node version to check: node scripts/pack-check.mjs

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "brokersocket-pack-"));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });

try {
  run("pnpm", ["pack", "--pack-destination", work], root);
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
  const project = join(work, "project");
  run("mkdir", ["-p", project], work);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  run(
    "npm",
    ["install", "--no-audit", "--no-fund", join(work, tarball), `typescript@${process.env.TS_VERSION ?? "5.9.3"}`],
    project,
  );

  writeFileSync(
    join(project, "check.mjs"),
    `import { Brokersocket, BrokersocketPartners, OutcomeUnknown, VERSION, isFinal } from "brokersocket";
const client = new Brokersocket({ apiKey: "bsk_example" });
const acct = client.account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");
const partners = new BrokersocketPartners({ apiKey: "bsp_example" });
if (typeof acct.get !== "function" || typeof acct.positions.closeAll !== "function" || typeof isFinal !== "function" || !(new OutcomeUnknown({ idempotencyKey: "k", cause: new Error("x") }) instanceof Error) || typeof partners.accounts.create !== "function" || typeof partners.accounts.update !== "function" || typeof partners.brokers.servers !== "function" || typeof partners.webhooks.replay !== "function" || typeof partners.capacity !== "function") {
  throw new Error("The package's exports are incomplete");
}
console.log("Imported brokersocket", VERSION, "on Node", process.versions.node);
`,
  );
  run("node", ["check.mjs"], project);

  writeFileSync(
    join(project, "check.ts"),
    `import { Brokersocket, BrokersocketPartners, type AccountView, type PartnerAccount, type TradeRequest } from "brokersocket";
const acct = new Brokersocket({ apiKey: "bsk_example" }).account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");
const partners = new BrokersocketPartners({ apiKey: "bsp_example" });
export const read: () => Promise<AccountView> = () => acct.get();
export const kind = (r: TradeRequest) => r.kind;
export const account: () => Promise<PartnerAccount> = () => partners.accounts.get("acc_1");
`,
  );
  writeFileSync(
    join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        lib: ["ES2023", "DOM"],
      },
    }),
  );
  run("npx", ["tsc", "-p", "."], project);
  console.log("The packed types check under TypeScript.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
