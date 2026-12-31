import type { Period } from "../../domain/reminders/period";
export type Rule = Period & { kind: "pause" | "purpose"; target: string; label: string };
export type RuleRequest = {
	effect: "pause" | "collection" | "purpose";
	target: string;
	from: string;
	through?: string | undefined;
	category?: string | undefined;
};
export type RuleApproval = {
	type: "rule";
	source: string;
	rule: Rule;
	previous: string | null;
	description: string;
};
