import type { ReminderReviewStats } from "../../domain/proactive/schedule";

const symptoms = [
	{ field: "silent", key: "improvement:silent", text: "通知の依頼に返信しなかった" },
	{ field: "plain", key: "improvement:plain", text: "通知の依頼に説明だけで答えた" },
] as const;

export function investigation(
	stats: ReminderReviewStats | null,
	available: (key: string) => boolean,
) {
	if (!stats) return;
	const symptom = symptoms
		.filter((s) => stats[s.field] >= 2 && available(s.key))
		.sort((a, b) => stats[b.field] - stats[a.field])[0];
	if (!symptom) return;
	const { key, text } = symptom;
	return {
		kind: "improvement" as const,
		key,
		text: "単発通知の対応についての改善相談",
		symptom: text,
	};
}

export function investigationRequest(text: string, quotedKey: () => string | undefined) {
	if (
		!/^(?:はい[、,\s]*)?(?:それで|調査を|調査と改善案を|改善案を)?(?:お願い(?:します)?|調べて(?:ください)?|進めて(?:ください)?)[。！!]*$/u.test(
			text.trim(),
		)
	)
		return;
	const key = quotedKey();
	const symptom = symptoms.find((s) => s.key === key);
	if (!symptom) return;
	return `くろひつじが単発の${symptom.text}可能性があります。原因を調査して改善案を提示してください。明確な依頼は登録し、情報不足なら確認し、家族同士の会話では登録しないことを架空の例と反例で検証する仕様にしてください。`;
}
