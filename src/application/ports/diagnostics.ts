import type { ConfigurationIssue, FailureCode } from "../../core/diagnostics";

export interface Diagnostics {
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
