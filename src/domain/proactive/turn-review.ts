// Only public, fixed labels may reach Web, LINE or an improvement request.
export const areas = {
	search: "Web検索",
	link: "URLの読み取り",
	calendar: "Googleカレンダー",
	reminders: "通知の照会・変更・定期登録",
	tasks: "タスク",
	lists: "共有リスト",
	garbage: "ごみ収集",
	assets: "家族資産の照会",
	jobs: "おしごとの依頼・定期調査",
	documents: "保存資料の参照",
	memory: "記憶の保存・確認",
	history: "過去の会話の検索",
	improvement: "機能の調査・改善",
	reply: "通常の質問への返信",
} as const;
export type Area = keyof typeof areas;
// An absent key means the tool was unavailable. 0 = offered, 1 = invoked.
export type ObservedTools = Partial<Record<Area, 0 | 1>>;
export type AreaReview = {
	area: Area;
	label: string;
	silent: number;
	unused: number;
	handled: number;
};
export function isArea(key: unknown): key is Area {
	return typeof key === "string" && Object.hasOwn(areas, key);
}

// A tool invocation is evidence of handling, never proof of a successful write.
const toolAreas = new Map<string, Area>([
	["search_web", "search"],
	["read_link", "link"],
	["check_family_calendar", "calendar"],
	["read_family_calendar", "calendar"],
	["propose_calendar_change", "calendar"],
	["list_tasks", "tasks"],
	["create_task", "tasks"],
	["change_task", "tasks"],
	["complete_task", "tasks"],
	["list_reminders", "reminders"],
	["create_reminder", "reminders"],
	["update_reminder", "reminders"],
	["change_reminder", "reminders"],
	["list_collections", "lists"],
	["manage_collection", "lists"],
	["get_garbage_schedule", "garbage"],
	["read_family_assets", "assets"],
	["read_saved_document", "documents"],
	["plan_job", "jobs"],
	["schedule_research", "jobs"],
	["stop_research", "jobs"],
	["list_memories", "memory"],
	["remember", "memory"],
	["get_thread", "history"],
	["search_threads", "history"],
	["search_conversations", "history"],
	["review_improvements", "improvement"],
	["inspect_code", "improvement"],
	["propose_improvement", "improvement"],
]);
export function toolArea(name: string) {
	return toolAreas.get(name);
}
