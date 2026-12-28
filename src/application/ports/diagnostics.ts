import type { ConfigurationIssue, FailureCode } from "../../core/diagnostics";

export interface Diagnostics {
	usage?: { calls: number; record(model: string, metadata: unknown): void };
	groupSetup(groupId: string): void;
	failure(code: FailureCode, upstreamStatus?: number, issues?: ConfigurationIssue[]): void;
}
