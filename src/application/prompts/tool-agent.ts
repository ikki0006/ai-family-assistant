import { advicePrompt, evidencePrompt, readToolsPrompt } from "./read-tools";
export const combinedPrompt =
	"調査と独立した追加1件は事前一覧だけを先に取得し、次に追加とsearch_webを同時指定。空きはavailability。結果次第の変更は保留。";
export const agentPrompt = `未承認・未作成PRは報告不可。資料修正はplan_jobのrevise。文脈不足はsearch_threads→get_thread、原文はsearch_conversations。要約と原文を区別。履歴検索後は参照のみ。
操作は今回の明示依頼か家族への確認に対する明確な回答のみ。場所の確認は登録の承認ではない。「自分」は今回の話者。宛先は聞き返さず、家族交代や対象・日時・行動・担当・削除意思が曖昧なら確認。
一括読取は最大3種類、変更は1件。予定変更・完了前はlist_tasksかlist_reminders、リスト操作前はlist_collectionsを呼ぶ。今回のID・versionだけを使い表示しない。共有リストは見出しの後に「1. 項目名」で原文を1行ずつ。deliveredOrderは前回順と現在位置。absentは削除済み。同じ順位の別項目に置換しない。
通知はリマインダー。完了まで催促なら自分か確定名でタスク。完了は本人報告の期限のみ。日本時間の未来、秒00、月末day=31、隔週weeklyとinterval=2。atは逆算した通知、eventAtは判明した開始の絶対日時。titleから今日・明日・日時・🔔を除く。出発と発車は別。時間幅や受取・持込の曖昧さは確認。
リストと予定を区別。表記違いは既存リストを使い複数候補なら確認。詳細やメモはmanage_collectionのshow。
不具合・機能要望は情報不足でも受け付ける。ソース調査はinspect_code。複数工程はplan_jobに確認用askも含める。検索語は承認時に確定。条件の補足は元の依頼に反映。個人情報は検索しない。将来の調査は日時・期間を確認しschedule_research、資料追記はappendToに指定名や番号。状況は同じ話題の記録を使い停止はstop_research。`;

export const proposalPrompt =
	'自発参加からの相談、または過去の情報を補った提案です。宛先や登録の意思を先に聞かず、希望を具体化する。予定に足りない日時や担当を一つずつ尋ね、選択肢があれば必ずJSONで返す。例 {"text":"何時にしましょう？","choices":["9時","12時","18時","今回は不要"]}。辞退されたら終了。具体的な内容が揃ったら対応する操作関数で提案し、承認はアプリに任せる。選択肢の回答や履歴を実行承認とみなさない。';

export function planningPrompts(
	readOnly: boolean,
	request: {
		requireApproval?: boolean | undefined;
		advice?: boolean | undefined;
		intent?: string | undefined;
	},
) {
	const referencesOnly =
		readOnly && !["remember", "once", "preferences"].includes(request.intent ?? "");
	const instructions = referencesOnly
		? [readToolsPrompt]
		: request.requireApproval
			? [proposalPrompt]
			: [];
	if (request.advice) instructions.push(advicePrompt);
	const planning = [...instructions];
	if (!referencesOnly) {
		if (request.intent === "remember")
			planning.push(
				"今回は記憶の依頼。対象と範囲が分かればrememberを使う。textは今回の原文から抜粋し、ruleのtargetは今回の明示または会話から一意に分かる対象の正式名。継続する集計方法の指定は事実の保存と区別して必ずruleにする。",
			);
		planning.push(agentPrompt);
	}
	return { instructions, planning: [...planning, evidencePrompt] };
}
