import type { IncomingText } from "../application/conversation/respond-to-mention";
import type { AccountSettings } from "../application/ports/calendar-accounts";
import { profileLinks } from "../infrastructure/persistence/d1/profile-links";

export function familySelection(db: D1Database, group: string) {
	const repo = profileLinks(db, group);
	async function choices(owner: string) {
		const [rows, issued] = await Promise.all([repo.list(owner), repo.code(owner)]);
		const linkCode =
			issued && !issued.speaker
				? { code: issued.code, name: issued.name, expires: issued.expires }
				: null;
		const profiles = await Promise.all(
			rows.map(async (row) => {
				const names: string[] = JSON.parse(row.names_json);
				const pending: string[] = JSON.parse(row.pending_json);
				const bytes = new TextEncoder().encode(JSON.stringify([group, owner, row]));
				const hash = await crypto.subtle.digest("SHA-256", bytes);
				const ref = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join(
					"",
				);
				return {
					ref,
					names,
					pending,
					status: row.status,
					matched: issued?.speaker === row.speaker,
					ambiguous: false,
				};
			}),
		);
		const display = (p: AccountSettings["profiles"][number]) =>
			(p.names[0] ?? p.pending[0])?.normalize("NFKC").toLowerCase();
		for (const p of profiles)
			p.ambiguous = profiles.some((other) => other !== p && display(p) === display(other));
		return { profiles, rows, linkCode };
	}
	return {
		async settings(owner: string) {
			const { profiles, linkCode } = await choices(owner);
			return { profiles, linkCode };
		},
		async link(owner: string, ref: string) {
			const { profiles, rows } = await choices(owner);
			const index = profiles.findIndex((p) => p.ref === ref);
			const profile = profiles[index];
			const row = rows[index];
			if (
				!row ||
				!profile ||
				profile.status !== "available" ||
				(!profile.names.length && !profile.pending.length)
			)
				throw Error("Unavailable profile");
			await repo.link(owner, row, profile.ambiguous);
		},
		async issueCode(owner: string, name: string) {
			for (const random of crypto.getRandomValues(new Uint32Array(3))) {
				if (await repo.issue(owner, name, String(100000 + (random % 900000)))) return;
			}
			throw Error("Link code unavailable");
		},
	};
}

export async function receiveLinkCode(
	db: D1Database,
	group: string,
	message: IncomingText,
	code: string,
) {
	const { speaker, messageId, occurredAt } = message;
	if (!speaker || !/^U[0-9a-f]{32}$/.test(speaker) || !messageId || !occurredAt)
		return "送信者を確認できません。家族LINEからもう一度送ってください。";
	const claimed = await profileLinks(db, group).claim(code, speaker, messageId, occurredAt);
	return claimed
		? "受け付けました。Webの設定に戻り、呼び名を確認して登録してください。"
		: "このコードは使えないか、すでに連携済みです。Webの設定を確認してください。";
}
