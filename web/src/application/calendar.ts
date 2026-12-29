import type { Command, Payload } from "../domain/api";
export type Settings = Payload["calendar"];
export type Item = Settings["accounts"][number]["calendars"][number];
export type Sharing = Item["sharing"];
export type Editors = Item["editors"];
export type Action = Command["calendar"];
export interface CalendarApi {
	settings(): Promise<Settings>;
	change(action: Action): Promise<void>;
}
