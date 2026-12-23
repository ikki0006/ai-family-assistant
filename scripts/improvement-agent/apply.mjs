import { readFile } from "node:fs/promises";
import { applyFiles } from "./files.mjs";
import { checkReview } from "./review.mjs";

const files = JSON.parse(await readFile(process.argv[2], "utf8"));
checkReview(files, JSON.parse(await readFile(process.argv[3], "utf8")));
await applyFiles(files);
