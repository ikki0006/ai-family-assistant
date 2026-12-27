import type { AssetSettings, goalProgress, summarize } from "../../domain/assets/summary";
import type { Account, Entry, Profile, Target } from "../../domain/assets/value";
export type AssetChange =
	| ({ type: "settings" } & AssetSettings)
	| { type: "create"; name: string; profile: Profile; id: string }
	| ({ type: "profile"; profile: Profile } & Target)
	| ({ type: "record" } & Entry);
export interface AssetStore {
	settings(): Promise<AssetSettings>;
	saveSettings(settings: AssetSettings): Promise<boolean>;
	accounts(now: string): Promise<Account[]>;
	profile(id: string): Promise<Profile | null>;
	create(owner: string, id: string, name: string, profile: Profile): Promise<boolean>;
	configure(target: Target, profile: Profile): Promise<boolean>;
	save(entry: Entry, now: string): Promise<boolean>;
}
export interface AssetPanel {
	load(): Promise<{
		settings: AssetSettings;
		progress: ReturnType<typeof goalProgress>;
		accounts: Account[];
		summary: ReturnType<typeof summarize>;
	}>;
	change(owner: string, change: AssetChange): Promise<"ok" | "invalid" | "conflict">;
}
