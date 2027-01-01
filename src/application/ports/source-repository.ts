/** A bounded, read-only snapshot of the configured public repository. */
export interface SourceRepository {
	manifest(): Promise<{ revision: string; paths: string[] }>;
	read(revision: string, paths: string[]): Promise<{ path: string; content: string }[]>;
}

/** Safe to report without including repository or transport details. */
export class SourceReadError extends Error {
	constructor(readonly reason: "limited" | "size" | "unavailable") {
		super(reason === "size" ? "Repository response too large" : "Repository read failed");
	}
}
