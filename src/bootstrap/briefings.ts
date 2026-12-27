import { agendaDay, readCalendar, renderAgenda } from "../application/proactive/agenda";
import { type Lock, deliverBriefings } from "../application/proactive/deliver";
import { familyTasks } from "../application/schedules/family-overview";
import { slots } from "../domain/proactive/schedule";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import type { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import type { Bindings } from "./create-app";
import { sharedCalendar } from "./shared-calendar";

export async function scheduleBriefings(env: Bindings, log: FamilyDeliveries, tick: number) {
	const groupId = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!groupId || !env.DB || !env.JOBS_QUEUE || !env.LINE_CHANNEL_ACCESS_TOKEN) return;
	log.prune(tick);
	const p = await briefingSettings(env.DB, groupId).load();
	if (slots(p, tick).some((s) => s.kind !== "extra" && log.available(s, p, tick)))
		await env.JOBS_QUEUE.send({ type: "briefing", groupId, tick });
}
export async function runBriefings(
	env: Bindings,
	log: FamilyDeliveries,
	store: SessionConversationStore,
	locked: Lock,
	tick: number,
) {
	const { DB: db, LINE_CHANNEL_ACCESS_TOKEN: token } = env;
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!group || !db || !token) return;
	await deliverBriefings(tick, briefingSettings(db, group), log, locked, async (slot) => {
		if (slot.kind === "extra") return;
		const day = agendaDay(slot);
		const guards: (() => Promise<boolean>)[] = [];
		const source = sharedCalendar(env, group, "", (fn) => guards.push(fn));
		const calendar = await readCalendar(source, day);
		const snapshot = async () => {
			const [notifications, tasks] = await Promise.all([
				createReminderRepository(db).active(group),
				familyTasks(createFamilyTasks(db), group, tick),
			]);
			return renderAgenda({ day, calendar, notifications, tasks }, slot.kind === "evening");
		};
		const text = await snapshot();
		return {
			current: async () =>
				(await snapshot()) === text && (await Promise.all(guards.map((fn) => fn()))).every(Boolean),
			send: async (key) => {
				const sender = createLinePushSender(token, fetch, diagnostics, async (id) => {
					await store.appendAssistant(
						`push:${id}`,
						`${day}の家族の予定・通知・タスクを案内しました。`,
						Date.now(),
						id,
					);
				});
				await sender.push(group, text, `briefing:${group}:${key}`);
			},
		};
	});
}
