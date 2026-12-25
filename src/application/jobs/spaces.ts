import { describePlan } from "../../domain/jobs/research";
import { confirmOptions } from "../conversation/confirmation";
import type { ReplyChoice, ResearchAction } from "../ports/quick-reply";
import type { Destination, SpaceCatalog, SpaceChange } from "../ports/spaces";

type Option = { label: string; choice: ReplyChoice };
export type Menu = { text: string; options?: Option[] };
const short = (id: string) => `#${id.slice(0, 8)}`;
function name(raw: string) {
	const title = raw.normalize("NFKC").trim().replace(/\s+/gu, " ");
	return title && Array.from(title).length <= 40 ? title : undefined;
}

function confirm(catalog: SpaceCatalog, text: string, change: SpaceChange): Menu {
	const deletion = change.kind === "deleteSpace" || change.kind === "deleteDocument";
	const stamp = catalog.stamp();
	return {
		text,
		options: confirmOptions(deletion ? "削除する" : "承認する", (approve) => ({
			kind: "space",
			change,
			stamp,
			approve,
		})),
	};
}

function create(catalog: SpaceCatalog, raw: string): Menu {
	const title = name(raw);
	if (!title) return { text: "スペース名は1〜40文字で指定してください。" };
	const existing = catalog.named(title);
	if (existing)
		return { text: `同名の「${existing.title}」があります。スペース詳細 ${short(existing.id)}` };
	return confirm(catalog, `家族共有のスペース「${title}」を作成しますか？`, {
		kind: "create",
		destination: { title },
	});
}

function spaces(catalog: SpaceCatalog, page: number): Menu {
	const rows = catalog.list((page - 1) * 5);
	const entries = rows
		.slice(0, 5)
		.map((s) => `${short(s.id)} ${s.title}（資料${s.count}件・保存待ち${s.pending}件）`);
	return {
		text: [
			...entries,
			rows.length > 5 ? `次は「スペース一覧 ${page + 1}」` : "",
			"「スペース作成 名前」「スペース詳細 #番号」「スペース削除 #番号」「資料一覧」で操作できます。",
		]
			.filter(Boolean)
			.join("\n"),
	};
}

function documents(catalog: SpaceCatalog, page: number, prefix?: string): Menu {
	const space = prefix ? catalog.find(prefix) : undefined;
	if (prefix && !space) return { text: "スペース一覧で番号を確認してください。" };
	const rows = catalog.documents((page - 1) * 5, space?.id);
	const entries = rows
		.slice(0, 5)
		.map((d) => `${short(d.key)} ${d.title}（第${d.version}版・${d.space ?? "未分類"}）`);
	const more = space ? `スペース詳細 ${short(space.id)}` : "資料一覧";
	return {
		text: [
			space?.title,
			...entries,
			rows.length ? "" : "このページに資料はありません。",
			rows.length > 5 ? `次は「${more} ${page + 1}」` : "",
			"「資料保存 #番号 スペース名」「資料削除 #番号」で操作できます。",
		]
			.filter(Boolean)
			.join("\n"),
	};
}

function documentAction(catalog: SpaceCatalog, key: string, raw?: string): Menu {
	const doc = catalog.document(key);
	if (!doc) return { text: "資料を特定できません。資料一覧で番号を確認してください。" };
	const label = `「${doc.title}」第${doc.version}版までの全${doc.count}版`;
	if (raw === undefined)
		return confirm(
			catalog,
			`${label}と関連する実行結果・更新待ちの依頼を削除しますか？元に戻せません。`,
			{ kind: "deleteDocument", key: doc.key },
		);
	if (doc.space) return { text: `「${doc.space}」に保存済みです。` };
	const title = name(raw);
	if (!title) return { text: "保存先の名前を1〜40文字で指定してください。" };
	const found = catalog.named(title);
	const destination = found ? { title: found.title, id: found.id } : { title };
	return confirm(
		catalog,
		`${label}を${found ? "既存" : "新規"}の「${destination.title}」に保存しますか？会話の期限後も家族で閲覧できます。`,
		{ kind: "file", key: doc.key, source: doc.source, destination },
	);
}

function pageNumber(raw: string) {
	return /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
}

function restore(raw: string, catalog: SpaceCatalog, source?: string): Menu {
	const [, key, number] =
		/^#?([a-f0-9]{8})\s+第?([1-9]\d{0,7})版?$/iu.exec(raw.normalize("NFKC")) ?? [];
	if (!key || !source) return { text: "「資料復元 #資料番号 版番号」の形で指定してください。" };
	const version = Number(number);
	const row = catalog.restore(key, version);
	if (!row)
		return { text: "保存済み資料の旧版を確認できません。資料番号と版番号を確認してください。" };
	if (row.identical) return { text: "最新版と同じ本文です。新しい版は作りません。" };
	const { title, space, update } = row.target;
	const goal = `「${title.slice(0, 90)}」を第${version}版から復元`;
	const plan = {
		goal,
		query: "",
		at: "now",
		days: 1,
		steps: [{ kind: "related" as const }],
		update,
		restore: { version, source: row.source },
	};
	return {
		text: `スペース「${space}」の「${title}」${short(update.key)}を復元しますか？\n現在は第${update.version}版です。第${version}版の本文をそのまま第${update.version + 1}版として追加し、これまでの版は残します。`,
		options: confirmOptions("復元する", (approve) => ({
			kind: "research",
			request: { source, plan },
			approve,
			...(update.space ? { filed: update.space } : {}),
		})),
	};
}
export function spaceCommand(
	text: string,
	catalog: SpaceCatalog,
	source?: string,
): Menu | undefined {
	const match =
		/^(スペース作成|スペース一覧|スペース詳細|スペース削除|資料一覧|資料保存|資料削除|資料復元)(?:\s+([\s\S]+))?$/u.exec(
			text.trim(),
		);
	if (!match) return;
	const [, op, raw = ""] = match;
	if (op === "資料復元") return restore(raw, catalog, source);
	if (op === "スペース作成") return create(catalog, raw);
	if (op === "スペース一覧" || op === "資料一覧") {
		const page = pageNumber(raw);
		return op === "スペース一覧" ? spaces(catalog, page) : documents(catalog, page);
	}
	const [, key, rest = ""] = /^#?([a-f0-9]{8})(?:\s+(.+))?$/iu.exec(raw) ?? [];
	if (!key) return { text: "一覧で8文字の番号を確認してください。" };
	if (op === "資料保存") return documentAction(catalog, key, rest);
	if (op === "スペース詳細") return documents(catalog, pageNumber(rest), key);
	if (rest) return { text: "削除する番号を1つ指定してください。" };
	if (op === "資料削除") return documentAction(catalog, key);
	const target = catalog.find(key);
	if (!target) return { text: "スペース一覧で番号を確認してください。" };
	return confirm(
		catalog,
		`「${target.title}」と資料${target.count}件の全版、保存待ち${target.pending}件、関連する実行結果と更新依頼を削除しますか？元に戻せません。`,
		{ kind: "deleteSpace", key: target.id },
	);
}

type Request = Extract<ResearchAction, { plan: unknown }>;
function proposedTitle(request: Request) {
	const goal = request.plan.goal.normalize("NFKC").trim().replace(/\s+/gu, " ");
	return name(request.plan.space ?? "") ?? Array.from(goal).slice(0, 40).join("").trim();
}

export function researchMenu(
	catalog: Pick<SpaceCatalog, "named">,
	request: ResearchAction,
	text: string,
	existing?: Destination,
): Menu & { options: Option[] } {
	const options = confirmOptions("実行する", (approve) => ({
		kind: "research",
		request,
		approve,
		...(existing?.id ? { filed: existing.id } : {}),
	}));
	if (!("plan" in request) || !request.plan.steps || request.plan.update)
		return {
			text: existing ? `${text}\n保存先「${existing.title}」に新しい版を追加します。` : text,
			options,
		};
	const title = proposedTitle(request);
	const match = catalog.named(title);
	const destination = match ? { title: match.title, id: match.id } : { title };
	const save: Option = {
		label: "保存して実行",
		choice: { kind: "research", request, approve: true, destination },
	};
	const once: Option = {
		label: "今回だけ実行",
		choice: { kind: "research", request, approve: true },
	};
	const change: Option = {
		label: "保存先を変える",
		choice: { kind: "destinations", request, offset: 0 },
	};
	const scope = request.plan.once
		? "今回はスペースに保存せず、実行履歴に残します。"
		: `保存先は${match ? "既存" : "新規"}の「${destination.title}」です。家族で共有し、会話の期限後も残ります。`;
	return {
		text: `${text}\n${scope}`,
		options: [
			request.plan.once ? once : save,
			...options.slice(1),
			change,
			...(request.plan.once ? [] : [once]),
		],
	};
}

export function destinations(
	catalog: Pick<SpaceCatalog, "named" | "list">,
	request: Request,
	offset: number,
): Menu {
	const rows = catalog.list(offset);
	const proposed = proposedTitle(request);
	const targets: Destination[] = rows.slice(0, 5).map(({ title, id }) => ({ title, id }));
	const same = catalog.named(proposed);
	if (proposed && !same) targets.push({ title: proposed });
	if (same && !targets.some((t) => t.id === same.id))
		targets.push({ title: same.title, id: same.id });
	const options: Option[] = targets.map((destination, i) => ({
		label: `${i + 1}に保存して実行`,
		choice: { kind: "research", request, approve: true, destination },
	}));
	if (rows.length > 5 || offset)
		options.push({
			label: rows.length > 5 ? "次の候補" : "最初の候補",
			choice: { kind: "destinations", request, offset: rows.length > 5 ? offset + 5 : 0 },
		});
	options.push({ label: "キャンセル", choice: { kind: "research", request, approve: false } });
	return {
		text: [
			describePlan(request.plan),
			"保存先を選ぶと、この内容で実行します。資料は会話の期限後も残ります。",
			...targets.map((t, i) => `${i + 1}. ${t.id ? "" : "新規作成 "}${t.title}`),
			"別の名前にする場合は「スペース作成 名前」で先に作成してください。",
		].join("\n"),
		options,
	};
}

export function resolveSpaceChoice(
	store: { applySpaceChange(change: SpaceChange, stamp: number, now: number): boolean },
	choice: Extract<ReplyChoice, { kind: "space" }>,
	now: number,
): Menu {
	if (!choice.approve) return { text: "キャンセルしました。" };
	const { change, stamp } = choice;
	if (!store.applySpaceChange(change, stamp, now))
		return { text: "対象が変わったか、移行・更新中です。一覧から確認し直してください。" };
	if (change.kind === "create") return { text: "スペースを作成しました。" };
	if (change.kind === "file") return { text: "資料をすべての版とともに保存しました。" };
	return {
		text: change.kind === "deleteSpace" ? "スペースを削除しました。" : "資料を削除しました。",
	};
}
