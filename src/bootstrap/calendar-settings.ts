import { base64url } from "jose";
import {
	type AccountSettings,
	CalendarLinkError,
	type Editors,
	type Sharing,
} from "../application/ports/calendar-accounts";
import {
	type CalendarBindings,
	checkConnection,
	exchange,
	googleAccount,
	loginUrl,
	proof,
	providers,
} from "../infrastructure/google-calendar/oauth";
import { calendarAccounts } from "../infrastructure/persistence/d1/calendar-accounts";
import { familySelection } from "./profile-links";

export function calendarSettings(env: CalendarBindings, db: D1Database, group: string) {
	const repo = calendarAccounts(db, group);
	const selection = familySelection(db, group);
	async function requireMember(owner: string) {
		const member = await repo.member(owner);
		if (!member) throw Error("Not linked");
		return member.id;
	}
	return {
		link: selection.link,
		issueCode: selection.issueCode,
		async settings(owner: string): Promise<AccountSettings> {
			const member = await repo.member(owner);
			return {
				name: member?.name ?? null,
				...(await selection.settings(owner)),
				providers: providers(env),
				accounts: member ? await repo.accounts(member.id) : [],
			};
		},
		async begin(owner: string, redirect: string) {
			const member = await requireMember(owner);
			const state = crypto.randomUUID();
			const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
			const challenge = await proof(verifier);
			const url = loginUrl(env, redirect, state, challenge);
			await repo.start(owner, state, challenge, member);
			return { url, verifier };
		},
		async finish(owner: string, state: string, verifier: string, redirect: string, code: string) {
			const pending = await repo.consume(owner, state, await proof(verifier));
			if (!pending) throw new CalendarLinkError("session");
			const { member } = pending;
			if (member !== (await repo.member(owner))?.id) throw new CalendarLinkError("session");
			const result = await exchange(env, code, verifier, redirect);
			const { row, items } = await googleAccount(env, result, member);
			try {
				await repo.save(row, items);
			} catch {
				throw new CalendarLinkError("save");
			}
		},
		async share(owner: string, ref: string, sharing: Sharing, version: number, editors: Editors) {
			await repo.share(await requireMember(owner), ref, sharing, version, editors);
		},
		async check(owner: string, ref: string) {
			const row = await repo.connection(await requireMember(owner), ref);
			if (!row) throw Error("Unavailable");
			await checkConnection(env, row);
		},
		async remove(owner: string, ref: string) {
			await repo.remove(await requireMember(owner), ref);
		},
		async unlink(owner: string) {
			await repo.unlink(await requireMember(owner));
		},
	};
}
