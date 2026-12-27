export type Sharing = "off" | "busy" | "details";
export type Editors = "none" | "owner" | "family";
export type Item = {
	ref: string;
	label: string;
	sharing: Sharing;
	editors: Editors;
	version: number;
};
export type Settings = {
	name: string | null;
	providers: { google: boolean };
	profiles: {
		ref: string;
		names: string[];
		pending: string[];
		status: "self" | "linked" | "available";
		matched: boolean;
		ambiguous: boolean;
	}[];
	linkCode: { code: string; expires: number; name: string } | null;
	accounts: { ref: string; email: string; writable: boolean; calendars: Item[] }[];
};
export type Action =
	| { type: "link"; ref: string }
	| { type: "issueCode"; name: string }
	| { type: "begin" }
	| { type: "share"; ref: string; sharing: Sharing; editors: Editors; version: number }
	| { type: "check"; ref: string }
	| { type: "remove"; ref: string }
	| { type: "unlink" };
export interface CalendarApi {
	settings(): Promise<Settings>;
	change(action: Action): Promise<void>;
}
