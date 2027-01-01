export interface CalendarEvent {
	occurrence?: string;
	title: string;
	start: string;
	endExclusive: string;
	allDay: boolean;
}
export interface FamilyCalendar {
	list(
		start: string,
		endExclusive: string,
	): Promise<{ events: CalendarEvent[]; truncated: boolean; unavailable?: string[] }>;
}
