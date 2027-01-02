import type { ReminderJob } from "../application/ports/reminder-repository";
import type { DaySource } from "../application/proactive/agenda";
import { deliverReminder } from "../application/reminders/deliver-reminder";
import { deliverTasks } from "../application/tasks/deliver-tasks";
import { formatJst } from "../core/jst";
import { rules } from "../infrastructure/persistence/d1/memory-rules";

import { createLinePushSender } from "../infrastructure/line/push-sender";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createFamilyTasks, familyTasksReady } from "../infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import type { Bindings } from "./create-app";

export async function recordNotice(
	store: SessionConversationStore,
	id: string,
	text: string,
	notice: {
		day: string;
		sources: readonly DaySource[];
		thread?: string | undefined;
		proposal?: boolean;
	},
) {
	await store.appendAssistant(
		`push:${id}`,
		text,
		Date.now(),
		id,
		notice.thread,
		undefined,
		notice.proposal,
	);
	store.threads.linkNotice(id, notice.day, notice.sources);
}

export class FamilyNotifications {
	constructor(
		private bindings: () => Bindings,
		private store: SessionConversationStore,
		private quickReplies: QuickReplies,
		private locked: <T>(fn: () => Promise<T>) => Promise<T>,
	) {}
	private get env() {
		return this.bindings();
	}
	async deliver(job: ReminderJob) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || job.groupId !== group) return;
		if (!this.env.DB || !this.env.LINE_CHANNEL_ACCESS_TOKEN)
			throw new Error("Missing reminder configuration");
		const db = this.env.DB;
		const repo = createReminderRepository(db);
		const sender = createLinePushSender(
			this.env.LINE_CHANNEL_ACCESS_TOKEN,
			fetch,
			diagnostics,
			(id, text) =>
				recordNotice(this.store, id, text, {
					day: formatJst(job.at).slice(0, 10),
					sources: ["list_reminders"],
				}),
		);
		await this.locked(async () =>
			deliverReminder(repo, sender, job, group, Date.now(), await rules(db, group, "pause")),
		);
	}
	async deliverTasks() {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.DB || !this.env.LINE_CHANNEL_ACCESS_TOKEN)
			throw new Error("Missing task configuration");
		const db = this.env.DB;
		if (!(await familyTasksReady(db))) return;
		await this.locked(async () => {
			const now = Date.now();
			await deliverTasks(
				createFamilyTasks(db),
				createLinePushSender(
					this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
					fetch,
					diagnostics,
					async (id, text, buttons) => {
						this.quickReplies.link(buttons, `push:${id}`);
						await recordNotice(this.store, id, text, {
							day: formatJst(now).slice(0, 10),
							sources: ["list_tasks"],
						});
					},
				),
				group,
				now,
				(task) => {
					const firstPerOwner = task.members
						.map((m) => ({
							member: m,
							occurrence: task.occurrences.find(
								(o) => o.speaker === m.speaker && o.doneAt === null && o.dueAt <= now,
							),
						}))
						.filter((x) => x.occurrence);
					// Each owner gets a separate batch; completing one must not consume another person's button.
					return firstPerOwner.flatMap(({ member, occurrence }) =>
						occurrence
							? this.quickReplies.issue(
									[
										{
											label: `${member.name.slice(0, 12)}さん完了`,
											choice: {
												kind: "task_complete",
												taskId: task.id,
												occurrenceId: occurrence.id,
												owner: member.speaker,
											},
										},
									],
									member.speaker,
									now,
									23 * 3600000,
								)
							: [],
					);
				},
			);
		});
	}
}
