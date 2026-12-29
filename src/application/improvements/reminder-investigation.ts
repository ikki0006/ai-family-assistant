import type { ReminderReviewStats, SecretaryReview } from "../../domain/proactive/schedule";

const symptoms = [
	{ field: "silent", key: "improvement:silent", text: "通知の依頼に返信しなかった" },
	{ field: "plain", key: "improvement:plain", text: "通知の依頼に説明だけで答えた" },
] as const;

const secretaryIssues = [
	{
		field: "verificationErrors",
		key: "improvement:incomplete",
		minimum: 2,
		text: "おしごとの完了判定で応答の形式や参照先に問題があった",
		subject: "おしごとの完了条件",
		test: "判定の形式不正と許可外の参照を拒み、承認済みの参照だけで補い、根拠不足や取消時は安全に止まること",
	},
	{
		field: "failed",
		key: "improvement:failed",
		minimum: 2,
		text: "おしごとを最後まで実行できなかった",
		subject: "おしごとの実行",
		test: "中断からの再開と処理失敗を区別し、結果不明の配信や資料更新を重複させないこと",
	},
	{
		field: "dismissed",
		key: "improvement:proposals",
		minimum: 3,
		text: "声かけで「今回は不要」が選ばれた",
		subject: "声かけの頻度やタイミング",
		test: "同じ用件や解決した話題を見送り、明示依頼や予約済み通知は止めないこと。無反応や辞退を失敗と決めつけないこと",
	},
] as const;
function secretaryInvestigation(
	stats: SecretaryReview | null,
	available: (key: string) => boolean,
) {
	if (!stats) return;
	const counts = { ...stats, verificationErrors: stats.malformed + stats.disallowed };
	const issue = secretaryIssues.find((i) => counts[i.field] >= i.minimum && available(i.key));
	if (issue)
		return {
			kind: "improvement" as const,
			key: issue.key,
			text: `${issue.subject}についての改善相談`,
			symptom: issue.text,
		};
}
export function investigation(
	stats: ReminderReviewStats | null,
	available: (key: string) => boolean,
	secretary: SecretaryReview | null = null,
) {
	if (!stats) return secretaryInvestigation(secretary, available);
	const symptom = symptoms
		.filter((s) => stats[s.field] >= 2 && available(s.key))
		.sort((a, b) => stats[b.field] - stats[a.field])[0];
	if (!symptom) return secretaryInvestigation(secretary, available);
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
	const issue = secretaryIssues.find((i) => i.key === key);
	if (issue)
		return `${issue.subject}を調査して改善案を提示してください。家族の実データを使わず、架空の例と反例で次の点を検証してください。${issue.test}。`;
	const symptom = symptoms.find((s) => s.key === key);
	if (!symptom) return;
	return `くろひつじが単発の${symptom.text}可能性があります。原因を調査して改善案を提示してください。明確な依頼は登録し、情報不足なら確認し、家族同士の会話では登録しないことを架空の例と反例で検証する仕様にしてください。`;
}
