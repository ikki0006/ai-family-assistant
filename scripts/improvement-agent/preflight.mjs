import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { biomeErrors, typeErrors, validateDiagnostics } from "./diagnostics.mjs";
import { validateFiles } from "./files.mjs";

const files = validateFiles(JSON.parse(readFileSync(process.argv[2], "utf8")));
function check(args, parse, codes) {
	const result = spawnSync("pnpm", ["exec", ...args], {
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
	});
	if (result.status === 0) return [];
	if (!codes.includes(result.status)) throw new Error(`Could not run ${args[0]}`);
	const errors = parse(result.stdout);
	if (!errors.length) throw new Error("Unrecognized checker failure");
	return errors.map(({ path, message }) => ({ path, message: message.slice(0, 400) }));
}

const issues = check(
	[
		"biome",
		"ci",
		"--colors=off",
		"--reporter=json",
		"--error-on-warnings",
		...files.map((f) => f.path),
	],
	biomeErrors,
	[1],
);
for (const project of ["tsconfig.json", "tsconfig.core.json"]) {
	const errors = check(["tsc", "--pretty", "false", "-p", project], typeErrors, [1, 2]);
	issues.push(...errors);
	if (errors.length) break;
}
const diagnostics = issues.length ? validateDiagnostics(issues.slice(0, 10), files) : [];
writeFileSync("diagnostics.json", JSON.stringify(diagnostics));
process.stdout.write(`Repairable diagnostics: ${diagnostics.length}\n`);
