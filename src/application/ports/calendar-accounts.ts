export type Sharing = "off" | "private" | "busy" | "details";
export type Provider = "line" | "google" | "edit";
export interface CalendarItem {
	ref: string;
	label: string;
	sharing: Sharing;
	version: number;
}
export interface Connection {
	id: string;
	member: string;
	subject: string;
	email: string;
	token: string;
	writable: number;
}
export type Source = CalendarItem & {
	connection: string;
	remote_id: string;
	speaker: string;
	name: string;
	token: string;
	member: string;
	writable: number;
};
export type Member = { id: string; name: string };
export type AccountSettings = {
	name: string | null;
	providers: { line: boolean; google: boolean };
	accounts: { ref: string; email: string; writable: boolean; calendars: CalendarItem[] }[];
};
export type CalendarChange = {
	ref: string;
	title: string;
	start: string;
	end: string;
	event?: string | undefined;
	etag?: string | undefined;
};
export type WebEvent = {
	title: string;
	start: string;
	endExclusive: string;
	allDay: boolean;
	event?: string;
	etag?: string;
};
export interface CalendarSettings {
	settings(owner: string): Promise<AccountSettings>;
	begin(
		owner: string,
		provider: Provider,
		redirect: string,
	): Promise<{ url: string; verifier: string }>;
	finish(
		owner: string,
		state: string,
		verifier: string,
		redirect: string,
		code: string,
	): Promise<void>;
	share(owner: string, ref: string, sharing: Sharing, version: number): Promise<void>;
	remove(owner: string, ref: string): Promise<void>;
	unlink(owner: string): Promise<void>;
	events(
		owner: string,
		ref: string,
		start: string,
	): Promise<{ events: WebEvent[]; truncated: boolean }>;
	write(owner: string, change: CalendarChange): Promise<void>;
}
