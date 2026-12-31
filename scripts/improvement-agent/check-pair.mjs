import { readFileSync } from "node:fs";
import { requireRegressionPair } from "../quality/policy.mjs";
import { validateFiles } from "./files.mjs";

// The candidate is applied only after this check against the pinned checkout.
const files = validateFiles(JSON.parse(readFileSync(process.argv[2], "utf8")));
requireRegressionPair(files, (path) => readFileSync(path, "utf8"));
