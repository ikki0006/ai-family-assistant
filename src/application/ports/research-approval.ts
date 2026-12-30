import type { ResearchJob, ResearchPlan } from "../../domain/jobs/research";
import type { DocumentRef } from "../../domain/jobs/workflow";
import type { Destination, RevisionCandidate, SpaceCatalog } from "./spaces";

export interface ResearchCatalog {
	spaces: Pick<SpaceCatalog, "named" | "list"> & { existing(key: string): Destination | undefined };
	documents: {
		quoted(lineId: string): string | undefined;
		search(term: string, key?: string, scope?: { thread: string }): RevisionCandidate[];
		target(
			thread: string,
			ref: DocumentRef,
		): { job: string; goal: string; revision: number; space?: string | null } | undefined;
	};
	list(thread: string): Pick<ResearchJob, "id" | "version" | "status" | "goal">[];
}

export interface ResearchApprovalStore extends ResearchCatalog {
	dismiss(thread: string, now: number): void;
	cancel(id: string, version: number): boolean;
	create(
		thread: string,
		source: string,
		plan: ResearchPlan,
		now: number,
		destination?: Destination,
		origin?: "family" | "assistant",
	): string;
	retryRevision(
		thread: string,
		source: string,
		retry: { id: string; version: number },
		plan: ResearchPlan,
		now: number,
	): string;
}
