export type Destination = { title: string; id?: string };
export type SpaceChange =
	| { kind: "create"; destination: Destination }
	| { kind: "file"; key: string; source: string; destination: Destination }
	| { kind: "deleteSpace" | "deleteDocument"; key: string };
export type Space = { id: string; title: string; count: number; pending: number };
export type DocumentHead = {
	key: string;
	version: number;
	source: string;
	title: string;
	space: string | null;
	count: number;
};

export interface SpaceCatalog {
	restore(
		key: string,
		version: number,
	): { target: RevisionCandidate; source: string; identical: boolean } | undefined;
	stamp(): number;
	list(offset: number): Space[];
	named(title: string): Space | undefined;
	find(prefix: string): Space | undefined;
	documents(offset: number, space?: string): DocumentHead[];
	document(prefix: string): DocumentHead | undefined;
}
export type RevisionCandidate = {
	title: string;
	space: string;
	update: import("../../domain/jobs/workflow").DocumentRef;
};
