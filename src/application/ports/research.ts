import type { ResearchPlan } from "../../domain/jobs/research";
export type ResearchCommand =
	| { type: "list_threads"; query: string; offset: number }
	| { type: "get_thread"; id: string }
	| { type: "list_agent_jobs"; thread?: string | undefined }
	| { type: "create_agent_job"; key: string; thread?: string | undefined; plan: ResearchPlan }
	| { type: "cancel_agent_job"; id: string; version: number };

export type ResearchHandler = (command: ResearchCommand) => Promise<unknown>;
