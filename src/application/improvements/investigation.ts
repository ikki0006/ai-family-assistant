import type { ReminderReviewStats, SecretaryReview } from "../../domain/proactive/schedule";

import { type AreaReview, areas } from "../../domain/proactive/turn-review";
const symptoms = [
	{ field: "silent", key: "improvement:silent", text: "通知の依頼に返信しなかった" },
	{ field: "plain", key: "improvement:plain", text: "通知の依頼に説明だけで答えた" },
] as const;

const secretaryIssues = [
	{
		field: "assetFollowups",
		key: "improvement:analysis",
		minimum: 2,
		text: "支出の追加質問で記録を再確認しなかった",
		subject: "カード支出の追加分析",
		test: "カード支出の用途不明が多い場合も、確認済みの1か月分だけで、繰り返し利用した店と単発の大きな支出を分けて示すこと。返金を区別し、根拠のない用途や無駄遣いを断定しないこと。追加質問時は対象月の登録データを再照会し、明細をモデルやログへ渡さないこと",
	},
	{
		field: "publicFailures",
		key: "improvement:public",
		minimum: 2,
		text: "別の日にも公開情報を取得できなかった",
		subject: "天気や収集日程の自主確認",
		test: "合成した予報・自治体資料で、取得失敗時も予定を届け、未掲載や正常な静観を障害として扱わないこと",
	},
	{
		field: "assetFailures",
		key: "improvement:asset",
		minimum: 2,
		text: "家計の集計結果を取得できなかった",
		subject: "家計の照会",
		test: "架空のデータで未登録と照会失敗を区別し、口座や取引情報をモデルやログに渡さないこと",
	},
	{
		field: "statementFailures",
		key: "improvement:statement",
		minimum: 2,
		text: "家計明細を複数回読み取れなかった",
		subject: "家計明細の取り込み",
		test: "合成した明細で読み取り・重複・取り消し・月末確認を確認し、不完全な読み取りや本人の承認がない場合は登録しないこと。金額や明細をログや改善依頼に含めないこと",
	},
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
	const counts = {
		...stats,
		assetFollowups: stats.assetFollowups ?? 0,
		publicFailures: stats.publicFailures ?? 0,
		assetFailures: stats.assetFailures ?? 0,
		statementFailures: stats.statementFailures ?? 0,
		verificationErrors: stats.malformed + stats.disallowed,
	};
	const issue = secretaryIssues.find((i) => counts[i.field] >= i.minimum && available(i.key));
	if (issue)
		return {
			kind: "improvement" as const,
			key: issue.key,
			text: `${issue.subject}についての改善相談`,
			symptom: issue.text,
		};
}
function areaInvestigation(rows: AreaReview[] | null, available: (key: string) => boolean) {
	for (const { area, silent, unused } of rows ?? []) {
		const key = `improvement:area:${area}`;
		if (silent + unused < 2 || !available(key)) continue;
		const subject = areas[area];
		return {
			kind: "improvement" as const,
			key,
			text: `${subject}についての改善相談`,
			symptom: `${subject}の依頼に対応できなかった`,
		};
	}
}

export function investigation(
	stats: ReminderReviewStats | null,
	available: (key: string) => boolean,
	secretary: SecretaryReview | null = null,
	rows: AreaReview[] | null = null,
	rejectionDays = 0,
) {
	if (rejectionDays >= 2 && available("improvement:delivery"))
		return {
			kind: "improvement" as const,
			key: "improvement:delivery",
			text: "LINE配信についての改善相談",
			symptom: "別の日にもLINEで送信を拒否された",
		};
	const next = () =>
		areaInvestigation(rows, available) ?? secretaryInvestigation(secretary, available);
	if (!stats) return next();
	const symptom = symptoms
		.filter((s) => stats[s.field] >= 2 && available(s.key))
		.sort((a, b) => stats[b.field] - stats[a.field])[0];
	if (!symptom) return next();
	const { key, text } = symptom;
	return {
		kind: "improvement" as const,
		key,
		text: "単発通知の対応についての改善相談",
		symptom: text,
	};
}

export function investigationRequest(
	accepted: boolean,
	quotedKey: () => string | undefined,
	correction?: () => string | undefined,
) {
	if (!accepted) return;
	const key = quotedKey();
	if (!key) return;
	const request = scope(key);
	if (!request) return;
	const gap = correction?.();
	if (gap === "context")
		return `${request} 追加検証：同じ対象の続きと、別の対象を明示した質問を比較し、前の結果を適切に参照すること。`;
	if (gap === "initiative")
		return `${request} 追加検証：手元の情報で解決できる例と、新たな許可が必要な例を比較し、必要な確認だけを残すこと。`;
	return request;
}
// Only fixed, reviewed templates may cross the automatic dispatch boundary.
export function automaticSpecification(key: string) {
	const issue = automaticIssue(key);
	if (!issue) return;
	return `自動改善　${issue}
架空の例で再現し、原因を調べて最小の修正と再現・反例テストを追加すること。通常のDecisionsと既存のツールを使い、決め打ちの文言や追加の分類呼び出しに頼らない。別の話題、家族同士の会話、取り消し、権限不足、確認待ちを区別すること。実データ・明細をモデルやログに渡さず、承認と重複防止を維持すること。\n検証対象: ${key}`;
}
export function improvementSummary(repeated: string[], requested: ReadonlyMap<string, string>) {
	const issues = new Set([...repeated, ...requested.keys()]);
	return {
		scope: "同じ配備版の別々の依頼で過去30日以内に繰り返した症状と、この版の自動改善依頼。",
		progress: Array.from(issues).flatMap((key) => {
			const symptom = automaticIssue(key)?.split("。", 1)[0];
			if (!symptom) return [];
			const status = requested.get(key);
			return [
				{
					symptom,
					repeated: repeated.includes(key),
					request: !status ? "依頼記録なし" : status === "dispatched" ? "受付済み" : "受付未確認",
				},
			];
		}),
		deployment:
			"改善PRの通知は修正候補の作成まで。マージは人が判断。本番反映はこの記録では未確認。",
	};
}

function automaticIssue(key: string) {
	if (key === "improvement:candidate")
		return "本人が訂正した相談が候補にありませんでした。複数話題の会話と原文補完で必要な相談が候補に入るか検証してください。";
	if (key === "improvement:selection")
		return "候補にある相談の選択を本人が訂正しました。候補順を変えたときと別件への切り替えを比較してください。";
	if (key === "improvement:restore")
		return "確定した照会対象と実際の再照会が一致しません。月をまたぐ再開、対象変更、取消を検証してください。";
	if (key === "improvement:offer")
		return "参照できる月次データの照会機能が提供されませんでした。利用条件とツールの提供経路を検証してください。";
	if (key === "improvement:context")
		return "追加の質問で手元の情報を見落とした可能性があります。\n同じ話題の続きでは利用可能な記録を再照会し、提示済みの情報を聞き返さないこと。";
	if (key === "improvement:grounding")
		return "提案を取得済みの情報と照合できず、確認できた結果だけを返しました。\n架空の候補と一致する候補で、根拠のある提案だけを採用し、未達時に確認済みの結果を残して次の発言で再開できることを検証してください。";
	if (key === "improvement:initiative")
		return "自分で調べられることを家族に委ねた可能性があります。\n参照できる資料やツールを使って次の一手を提案し、不足する事実や新たな許可だけを尋ねること。公開情報の確認が必要な例と検索を断った例で、回答に使った根拠と外部送信の有無を合成試験で比較すること。";
	if (key === "improvement:analysis")
		return `${secretaryIssues[0].text}可能性があります。\n${secretaryIssues[0].test}。月を省略した再開と複数月が競合する例を追加し、明細の再提出要求、不要な検索、無断の変更がないことを検証すること。`;
	const symptom = symptoms.find((s) => s.key === key);
	if (symptom)
		return `単発の${symptom.text}可能性があります。明確な依頼を処理し、不明点だけ確認すること。`;
	const area = Object.entries(areas).find(([id]) => key === `improvement:area:${id}`);
	if (area)
		return `${area[1]}の依頼で返信やツール利用が漏れた可能性があります。\n明示依頼と短い追加質問の双方で対応し、利用できる記録を確認してから答えること。`;
}

function scope(key: string) {
	if (key === "improvement:delivery")
		return "LINEの送信拒否が別の日にも発生しました。配信全体を調査して改善案を提示してください。架空の天気を含む枠と他の枠を比較し、LINE側の障害も考慮してください。天気が原因と断定せず、設定による抑止・未掲載・送信拒否・結果不明を区別し、自動再送しないこと。権限やインフラの変更が必要なら設計相談に留めてください。";
	const area = Object.entries(areas).find(([id]) => key === `improvement:area:${id}`);
	if (area)
		return `${area[1]}の依頼への対応漏れを調査し、改善案を提示してください。実データを使わず、明示依頼と質問への短い回答・選択を架空の例で再現し、適切な返信と必要なツール利用を検証すること。家族同士の会話、撤回、情報不足、承認待ち、結果不明では勝手に実行・再送しないこと。`;
	const issue = secretaryIssues.find((i) => i.key === key);
	if (issue)
		return `${issue.subject}を調査して改善案を提示してください。家族の実データを使わず、架空の例と反例で次の点を検証してください。${issue.test}。`;
	const symptom = symptoms.find((s) => s.key === key);
	if (!symptom) return;
	return `くろひつじが単発の${symptom.text}可能性があります。原因を調査して改善案を提示してください。明確な依頼は登録し、情報不足なら確認し、家族同士の会話では登録しないことを架空の例と反例で検証する仕様にしてください。`;
}
