import { decisionContext } from "./adr-context.mjs";

const paths = process.argv.slice(2);
if (!paths.length) throw new Error("Usage: pnpm adr:context <path> ...");
process.stdout.write(`${decisionContext(paths).join("\n") || "No matching ADR summaries."}\n`);
