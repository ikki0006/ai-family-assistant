import { base64url } from "jose";
import {
	type AccountSettings,
	type CalendarChange,
	CalendarLinkError,
	type Provider,
	type Sharing,
} from "../application/ports/calendar-accounts";
import {
	type CalendarBindings,
	accessToken,
	exchange,
	googleAccount,
	loginUrl,
	proof,
	providers,
} from "../infrastructure/google-calendar/oauth";
import { personalEvents, writeEvent } from "../infrastructure/google-calendar/personal";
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
	async function source(owner: string, ref: string) {
		const row = await repo.personal(await requireMember(owner), ref);
		if (!row) throw Error("Disabled");
		return row;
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
		async begin(owner: string, provider: Provider, redirect: string) {
			const member = await requireMember(owner);
			const state = crypto.randomUUID();
			const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
			const challenge = await proof(verifier);
			const url = loginUrl(env, provider, redirect, state, challenge);
			await repo.start(owner, state, provider, challenge, member);
			return { url, verifier };
		},
		async finish(owner: string, state: string, verifier: string, redirect: string, code: string) {
			const pending = await repo.consume(owner, state, await proof(verifier));
			if (!pending) throw new CalendarLinkError("session");
			const { provider, member } = pending;
			if (member !== (await repo.member(owner))?.id) throw new CalendarLinkError("session");
			const result = await exchange(env, code, verifier, redirect);
			const { row, items } = await googleAccount(env, result, member, provider === "edit");
			try {
				await repo.save(row, items);
			} catch {
				throw new CalendarLinkError("save");
			}
		},
		async share(owner: string, ref: string, sharing: Sharing, version: number) {
			await repo.share(await requireMember(owner), ref, sharing, version);
		},
		async remove(owner: string, ref: string) {
			await repo.remove(await requireMember(owner), ref);
		},
		async unlink(owner: string) {
			await repo.unlink(await requireMember(owner));
		},
		async events(owner: string, ref: string, start: string) {
			const row = await source(owner, ref);
			const end = new Date(Date.parse(start) + 7 * 86400000).toISOString().slice(0, 10);
			const result = await personalEvents(row, await accessToken(env, row), start, end, true);
			if ((await source(owner, ref)).version !== row.version) throw Error("Changed");
			return result;
		},
		async write(owner: string, change: CalendarChange) {
			const row = await source(owner, change.ref);
			if (!row.writable) throw Error("Read only");
			const token = await accessToken(env, row);
			if ((await source(owner, change.ref)).version !== row.version) throw Error("Changed");
			await writeEvent(row, token, change);
		},
	};
}
