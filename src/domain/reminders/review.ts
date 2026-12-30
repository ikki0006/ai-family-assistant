import { formatJst, parseJst } from "./recurrence";

const ask =
	/(?:リマインド|通知)(?:を)?(?:して(?:ください|ね|ほしい)?|お願い(?:します)?)|知らせて(?:ください|ね|ほしい)?/u;
const excluded =
	/変更|削除|解除|停止|再開|キャンセル|登録済|一覧|毎|繰り返|不要|いらない|しないで|やめ|取り消|取消|って言|と言|場合|例えば|「|」|https?:|口座|秘密|パスワード|暗証|クレジット|円|[¥￥$]/u;

export function reminderRequest(text: string) {
	const normalized = text.normalize("NFKC").trim();
	const match = ask.exec(normalized);
	return (
		!!match &&
		!excluded.test(normalized) &&
		/^[!。?\s]*$/u.test(normalized.slice(match.index + match[0].length))
	);
}

// Only a single unambiguous date and time written by the family member can justify a later nudge.
export function reviewTime(text: string, now: number) {
	const input = text.normalize("NFKC").trim();
	// The caller already checked intent. Reject ambiguous or sensitive values independently.
	if (excluded.test(input)) return;
	const date =
		/(?<![0-9])([0-9]{4})(?:年|[/-])([0-9]{1,2})(?:月|[/-])([0-9]{1,2})(?:日\s*|\s+)([0-9]{1,2})(?:時(?:([0-9]{1,2})分)?|:([0-9]{2}))/u;
	const match = date.exec(input);
	if (!match) return;
	if (!/^\s*(?:に|、|通知|リマインド|知らせて)/u.test(input.slice(match.index + match[0].length)))
		return;
	const rest = input.replace(date, "");
	if (
		/[0-9時分秒〜~午]|今日|明日|昨日|来週|来月|半|前日|翌日|前に|後に|ごろ|頃|から|まで|くらい|ぐらい|または|あるいは|海外|現地|UTC|GMT|(?:通知|リマインド|知らせて).*(?:通知|リマインド|知らせて)/iu.test(
			rest,
		)
	)
		return;
	const [, year, month, day, hour, minute, colon] = match;
	const pad = (n?: string) => (n ?? "0").padStart(2, "0");
	try {
		const at = parseJst(
			`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute ?? colon)}:00+09:00`,
		);
		if (at > now && at <= now + 366 * 86400000) return at;
	} catch {
		return;
	}
}

const claim =
	/(?:登録|設定|セット|予約)(?:を)?(?:しました|したよ|しておきました|完了)|(?:リマインド|通知|お知らせ)します/u;

export function correctReminderClaim(
	request: string,
	answer: string,
	now: number,
	classifiedOnce = false,
) {
	// Also catch obvious false success claims during a classifier outage.
	if (excluded.test(request.normalize("NFKC")) || (!classifiedOnce && !reminderRequest(request)))
		return;
	const sentences = answer.match(/[^。！!？?\n]+[。！!？?]?/gu) ?? [];
	if (!sentences.some((s) => claim.test(s) && !/[?？]|しますか|しましたか/u.test(s))) return;
	const at = reviewTime(request, now);
	if (at) return `まだ通知の登録を確認できていません。${formatJst(at)}（日本時間）に通知しますか？`;
	return "まだ通知の登録を確認できていません。通知したい日時と内容を教えてもらえますか？";
}
