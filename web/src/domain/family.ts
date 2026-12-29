import type { Payload } from "./api";

export type Task = Payload["tasks"]["tasks"][number];
export type SharedList = Payload["lists"]["lists"][number];
export type CollectionCalendar = NonNullable<Payload["collections"]["collections"]>;
export type SpacePage = Payload["spaces"]["spaces"];
export type SpaceOverview = NonNullable<SpacePage["overview"]>;
export type SpaceLink = NonNullable<SpacePage["selected"]>;
export type Research = Payload["jobs"]["jobs"][number];
export type Edition = NonNullable<Research["edition"]>;
export type TopicPage = Payload["topics"]["topics"];
export type Topic = TopicPage["items"][number];
export type Section =
	| "jobs"
	| "spaces"
	| "topics"
	| "reminders"
	| "recurring"
	| "tasks"
	| "lists"
	| "collections";
export type PageData = Payload[Section];
