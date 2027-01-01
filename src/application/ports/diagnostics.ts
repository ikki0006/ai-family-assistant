import type { ConfigurationIssue, FailureCode } from "../../core/diagnostics";

export type LookupResolution =
	| "sourceNeeded"
	| "unresolved"
	| "unverifiedFacility"
	| "covered"
	| "facility"
	| "merchant"
	| "forecast"
	| "official"
	| "query";
export type ReadStage = "selected" | "returned" | "failed" | "included" | "direct";
export interface Diagnostics {
	evidence?(name: string, stage: ReadStage): void;
	tool?(name: string, offeredOnly?: boolean): void;
	usage?: {
		calls: number;
		retryUntil: number;
		retries: number;
		recovered: number;
		record(model: string, metadata: unknown): void;
	};
	groupSetup(groupId: string): void;
	failure(code: FailureCode, upstreamStatus?: number, issues?: ConfigurationIssue[]): void;
}
