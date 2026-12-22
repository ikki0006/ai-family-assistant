import type { ConversationSnapshot } from "../application/conversation/conversation";
import type { FamilyProfile } from "../application/ports/family-profiles";
import type { GenerationJob } from "../application/ports/generation-queue";
import type { TextGenerator } from "../application/ports/text-generator";
import { followupContextPrompt } from "../application/prompts/links";
import { participationPrompt, reminderPlannerPrompt } from "../application/prompts/reminders";
import { taskPlannerPrompt } from "../application/prompts/tasks";
import { createFamilyLists, familyListsReady } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyTasks, familyTasksReady } from "../infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
export async function planLegacyConversation(
	generator: TextGenerator,
	quoted: string | undefined,
	db: D1Database,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	latest: string,
	followup: { text: string } | undefined,
	profileContext: Pick<FamilyProfile, "speaker" | "names" | "pending" | "version">[],
) {
	const tasksReady = await familyTasksReady(db);
	const taskState = tasksReady
		? await createFamilyTasks(db).load(job.groupId)
		: { version: 0, tasks: [] };
	const taskVersion = taskState.version;
	const existing = await createReminderRepository(db).list(job.groupId);
	const listsReady = await familyListsReady(db);
	const listState = listsReady
		? await createFamilyLists(db).load(job.groupId)
		: { version: 0, lists: [] };
	const listVersion = listState.version;
	const plan = await generator.generate({
		system: reminderPlannerPrompt + participationPrompt + followupContextPrompt + taskPlannerPrompt,
		messages: [
			{
				role: "user",
				content: JSON.stringify({
					now: new Date(Date.now() + 9 * 3600000).toISOString().replace("Z", "+09:00"),
					profiles: profileContext,
					tasksAvailable: tasksReady,
					tasks: taskState.tasks.map((t) => ({
						...t,
						occurrences: t.occurrences.filter((o) => o.doneAt === null).slice(0, 50),
					})),
					collectionsAvailable: listsReady,
					collections: listState.lists.map((l) => ({
						id: l.id,
						name: l.name,
						aliases: l.aliases,
						items: l.items.map((i) => ({ id: i.id, text: i.text })),
					})),
					speaker: snapshot.messages.at(-1)?.speaker,
					passive: job.passive === true,
					latest,
					quoted,
					followupQuestion: followup?.text,
					history: snapshot.messages
						.slice(-6)
						.map((m) => ({ role: m.role, speaker: m.speaker, text: m.text.slice(0, 1000) })),
					existing: existing.map((r) => ({
						id: r.id,
						version: r.version,
						title: r.title,
						kind: r.kind,
						interval: r.interval ?? 1,
						day: r.day ?? undefined,
						month: r.month ?? undefined,
						at: new Date(r.next_at + 9 * 3600000).toISOString().replace("Z", "+09:00"),
						status: r.status,
					})),
				}),
			},
		],
	});
	return { tasksReady, taskVersion, listsReady, listVersion, plan };
}
