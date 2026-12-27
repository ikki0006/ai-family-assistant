export type Sharing = "off" | "private" | "busy" | "details";
export type Item = { ref: string; label: string; sharing: Sharing; version: number };
export type Settings = {
	name: string | null;
	providers: { line: boolean; google: boolean };
	accounts: { ref: string; email: string; writable: boolean; calendars: Item[] }[];
};
export type Entry = {
	title: string;
	start: string;
	endExclusive: string;
	allDay: boolean;
	event?: string | undefined;
	etag?: string | undefined;
};
export type Action =
	| { type: "begin"; provider: "line" | "google" | "edit" }
	| { type: "share"; ref: string; sharing: Sharing; version: number }
	| { type: "remove"; ref: string }
	| { type: "unlink" }
	| {
			type: "write";
			ref: string;
			title: string;
			start: string;
			end: string;
			event?: string | undefined;
			etag?: string | undefined;
	  };
export interface CalendarApi {
	settings(): Promise<Settings>;
	events(ref: string, start: string): Promise<{ events: Entry[]; truncated: boolean }>;
	change(action: Action): Promise<void>;
}
