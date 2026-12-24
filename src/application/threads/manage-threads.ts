import type { ConversationThread } from "../../domain/threads/thread";
import type { ThreadRepository } from "../ports/thread-repository";

const labels = { active: "進行中", waiting: "回答待ち", resolved: "完了", archived: "保管中" };
function heading(t: ConversationThread) {
	const day = new Date(t.last_message_at + 9 * 3600000).toISOString().slice(0, 10);
	return `${t.title || "整理待ち"}（${labels[t.status]}・${day}） #${t.id.slice(0, 8)}`;
}
export function threadCommand(text: string, repo: ThreadRepository["threads"]) {
	const match = /^(?:話題|スレッド)(一覧|詳細|削除)(?:\s+#?([\da-f]+))?$/iu.exec(text.trim());
	if (!match) return;
	const [, action, key] = match;
	if (action === "一覧") {
		const page = key && /^[1-9]\d{0,4}$/.test(key) ? Number(key) : 1;
		const rows = repo.list("", 6, (page - 1) * 5);
		if (!rows.length) return { text: "このページに話題はありません。" };
		return {
			text: [
				...rows.slice(0, 5).map(heading),
				"メンションして「話題詳細 #番号」「話題削除 #番号」で選択できます。",
				rows.length > 5 ? `続きは「話題一覧 ${page + 1}」` : "",
			]
				.join("\n")
				.trim(),
		};
	}
	if (!key || key.length !== 8) return { text: "「話題一覧」で8文字の番号を確認してください。" };
	const topic = repo.byPrefix(key.toLowerCase());
	if (!topic) return { text: "話題を特定できません。「話題一覧」を確認してください。" };
	const details = `${heading(topic)}\n${topic.summary || "まだ要約はありません。"}`;
	if (action === "詳細") return { text: details };
	return {
		text: `${details}\nこの話題の原文・要約・予約中の調査と結果・根拠が含まれる長期記憶を削除しますか？予定やプロフィールは残ります。`,
		target: topic,
	};
}
