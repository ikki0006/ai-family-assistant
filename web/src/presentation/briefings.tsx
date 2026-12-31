import { useQuery } from "@tanstack/react-query";
import { BellRing, Bookmark } from "lucide-react";
import { useState } from "react";
import { nextBriefing } from "../../../shared/briefings";
import type {
	BriefingApi,
	BriefingStats,
	Preferences,
	ReminderReviewStats,
} from "../application/briefings";
import { ReleaseReview } from "./release-review";
import { Button } from "./ui/button";
const levels = [
	["quiet", "控えめ", "朝・夜のまとめだけで提案します。"],
	["standard", "標準", "1時間ごとに、確認の時期が来た話や直近の準備を検討します。"],
	["active", "積極的", "30分ごとに、期限のない話や少し先の準備も検討します。"],
] as const;
const field = "rounded-xl border bg-background min-h-11 px-2 text-base min-w-0";
function HomeFields({
	p,
	change,
}: { p: Preferences; change: (next: Partial<Preferences>) => void }) {
	return (
		<details className="space-y-3">
			<summary className="cursor-pointer font-medium">家族の拠点と最寄り駅</summary>
			<p className="text-sm text-muted-foreground">
				番地や建物名は入力しないでください。地域を変更すると以前の収集表の案内を止め、徒歩分数をリセットします。市区町村の変更時は町名・駅も再設定してください。経路サービスには送信しません。
			</p>
			<label className="grid gap-1">
				市区町村
				<input
					className={field}
					maxLength={32}
					value={p.municipality ?? ""}
					onChange={(e) => change({ municipality: e.target.value })}
				/>
			</label>
			<label className="grid gap-1">
				町名・丁目（任意）
				<input
					className={field}
					maxLength={32}
					value={p.district ?? ""}
					onChange={(e) => change({ district: e.target.value })}
				/>
			</label>
			<label className="grid gap-1">
				最寄り駅（駅まで入力）
				<input
					className={field}
					maxLength={32}
					value={p.station ?? ""}
					onChange={(e) => change({ station: e.target.value })}
				/>
			</label>
			<label className="grid gap-1">
				徒歩分数（任意）
				<input
					type="number"
					className={field}
					min={1}
					max={180}
					value={p.walkMinutes ?? ""}
					onChange={(e) => change({ walkMinutes: e.target.value ? Number(e.target.value) : null })}
				/>
			</label>
		</details>
	);
}
function Form({
	settings,
	api,
	reload,
}: { settings: Preferences; api: BriefingApi; reload: () => Promise<void> }) {
	const [draft, set] = useState<Preferences>();
	const p = draft ?? settings;
	const [notice, say] = useState("");
	const [pending, busy] = useState(false);
	function change(next: Partial<Preferences>) {
		set({ ...p, ...next });
		say("");
	}
	function check(
		key: "morning" | "evening" | "preparation" | "conversations" | "autoImprove",
		label: string,
	) {
		return (
			<label className="flex min-h-11 items-center gap-3 font-medium">
				<input
					className="size-5 accent-primary"
					type="checkbox"
					checked={p[key] ?? false}
					onChange={(e) => change({ [key]: e.target.checked })}
				/>
				{label}
			</label>
		);
	}
	function time(key: "morningAt" | "eveningAt" | "quietFrom" | "quietTo", label: string) {
		return (
			<input
				aria-label={label}
				className={field}
				type="time"
				step={300}
				required
				value={p[key]}
				onChange={(e) => change({ [key]: e.target.value })}
			/>
		);
	}
	async function save() {
		if (p.morning && p.evening && p.morningAt === p.eveningAt)
			return say("朝と夜は別の時刻にしてください。");
		if ((p.weatherLinked || p.district) && !p.municipality)
			return say("市区町村を入力してください。");
		if (p.walkMinutes && !p.station) return say("最寄り駅を入力してください。");
		busy(true);
		try {
			const result = await api.save(settingsPatch(p, settings));
			await reload();
			set(undefined);
			say(
				result === "ok"
					? "家族の設定を保存しました。"
					: "先に変更がありました。最新の設定を確認してください。",
			);
		} catch {
			say("保存を確認できませんでした。再読み込みしてください。");
		} finally {
			busy(false);
		}
	}
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<fieldset disabled={pending} className="min-w-0 space-y-4">
				<p className="text-sm text-muted-foreground">
					家族LINE全員に届きます。時刻は日本時間で5分刻みです。
				</p>
				<div className="space-y-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						{check("morning", "朝の予定")}
						{time("morningAt", "朝の配信時刻")}
					</div>
					<div className="flex flex-wrap items-center justify-between gap-2">
						{check("evening", "夜の振り返り")}
						{time("eveningAt", "夜の配信時刻")}
					</div>
					<p className="text-sm text-muted-foreground">
						朝は今日、夜は明日の共有予定・通知・タスク・ごみの収集をまとめます。
					</p>
					<p className="font-medium">{nextBriefing(p, Date.now())}</p>
					<p className="text-sm text-muted-foreground">
						資産の月初の案内・金額の配信は「資産 → 将来 → 目標とLINE配信を設定」で変更できます。
					</p>
				</div>
				<fieldset className="grid gap-2 border-t pt-3">
					<legend className="font-bold">くろひつじの積極性</legend>
					{levels.map(([level, label, help]) => (
						<label
							key={level}
							className="flex cursor-pointer items-start gap-3 rounded-2xl border p-3 has-checked:bg-secondary"
						>
							<input
								type="radio"
								className="mt-1 size-4 shrink-0 accent-primary"
								name="initiative"
								checked={p.level === level}
								onChange={() => change({ level })}
							/>
							<span>
								<strong>{label}</strong>
								<span className="block text-sm">{help}</span>
							</span>
						</label>
					))}
				</fieldset>
				<div>
					<HomeFields p={p} change={change} />
					{check("conversations", "会話の続きから提案")}
					{check("preparation", "予定の準備を提案")}
					<label className="grid gap-2 font-medium">
						天気の提案エリア
						<select
							className={field}
							value={p.weatherLinked ? "home" : (p.weather ?? "off")}
							onChange={(e) =>
								e.target.value === "home"
									? change({ weatherLinked: true })
									: change({
											weatherLinked: false,
											weather: e.target.value as NonNullable<Preferences["weather"]>,
										})
							}
						>
							<option value="home">拠点に合わせる（未対応地域はオフ）</option>
							<option value="off">提案しない</option>
							<option value="tokyo">東京地方</option>
							<option value="saitama">埼玉県南部</option>
							<option value="chiba">千葉県北西部</option>
							<option value="yokohama">神奈川県東部</option>
						</select>
					</label>
					<p className="text-sm text-muted-foreground">
						気象庁の予報をもとに、予定がない日も傘や暑さ・寒さへの備えが役立つときにお知らせします。
					</p>
				</div>
				{p.level !== "quiet" && (
					<>
						<label className="flex items-center justify-between gap-2">
							追加の提案は1日
							<select
								className={field}
								value={p.limit}
								onChange={(e) => change({ limit: Number(e.target.value) })}
							>
								{[0, 1, 2, 3, 4, 5].map((n) => (
									<option key={n} value={n}>
										{n === 0 ? "なし" : `最大${n}回`}
									</option>
								))}
							</select>
						</label>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>おやすみ時間</span>
							<div className="flex flex-wrap items-center gap-1">
								{time("quietFrom", "おやすみ開始")}〜{time("quietTo", "おやすみ終了")}
							</div>
						</div>
						<p className="text-sm text-muted-foreground">
							同じ開始・終了時刻で静音を解除します。朝・夜のまとめと登録済みの通知は設定時刻に届きます。
						</p>
					</>
				)}
				<div className="border-t pt-2">
					{check("autoImprove", "繰り返す対応漏れの修正案を自動で作る")}
					<p className="text-sm">
						同じ問題を2回検知すると、症状を表す定型文だけをGitHubと実装AIに送ります。会話や明細は送りません。検証を通った修正案はLINEでお知らせします。反映には人の確認が必要です。
					</p>
				</div>
				<Button type="submit" className="w-full">
					{pending ? "保存中…" : "声かけ設定を保存"}
				</Button>
			</fieldset>
			<output className="block pt-2 text-sm">{notice}</output>
		</form>
	);
}

export function RememberedSettings({ api }: { api: BriefingApi }) {
	const [open, toggle] = useState(false);
	const query = useQuery({
		queryKey: ["memory-rules"],
		queryFn: api.memoryRules,
		enabled: open,
		retry: false,
	});
	return (
		<section className="rounded-2xl border bg-card px-4">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => toggle(!open)}
				className="flex w-full items-center gap-2 py-4 text-left font-bold"
			>
				<Bookmark size={19} aria-hidden />
				家族で覚えた設定<span className="ml-auto text-sm">{open ? "閉じる" : "一覧"}</span>
			</button>
			{open && (
				<div className="space-y-3 pb-4 text-sm leading-6">
					{query.isError ? (
						<p role="alert">
							設定を取得できませんでした。{" "}
							<Button variant="outline" onClick={() => query.refetch()}>
								再試行
							</Button>
						</p>
					) : !query.data ? (
						"読み込み中…"
					) : (
						<>
							{(
								[
									["通知のお休み", query.data.pauses],
									["カードの費目", query.data.purposes],
								] as const
							).map(([title, rows]) => (
								<div key={title}>
									<h3 className="font-bold text-primary">
										{title}（{rows.length}件）
									</h3>
									{rows.length ? (
										<ul className="max-h-56 divide-y overflow-y-auto [overflow-wrap:anywhere]">
											{rows.map((row, i) => (
												<li key={`${i}-${row}`} className="py-2">
													{row}
												</li>
											))}
										</ul>
									) : (
										<p>登録はありません。</p>
									)}
								</div>
							))}
						</>
					)}
					<p className="rounded-xl bg-secondary p-3">
						家族LINEでくろひつじに「来月から架空市場は食料品に分類すると覚えて」のように伝え、内容を確認して「実行する」を押してください。削除はLINEの「記憶一覧」から確認できます。
					</p>
				</div>
			)}
		</section>
	);
}
export function Briefings({ api }: { api: BriefingApi }) {
	const [open, toggle] = useState(false);
	const query = useQuery({
		queryKey: ["briefings"],
		queryFn: api.read,
		enabled: open,
		retry: false,
		refetchOnWindowFocus: false,
	});
	return (
		<section className="rounded-2xl border bg-card px-4">
			<button
				type="button"
				className="flex w-full items-center gap-2 py-4 text-left font-bold"
				aria-expanded={open}
				onClick={() => toggle(!open)}
			>
				<BellRing size={19} />
				くろひつじの声かけ<span className="ml-auto text-sm">{open ? "閉じる" : "設定"}</span>
			</button>
			{open && (
				<div className="pb-3">
					{query.data ? (
						<>
							<Form
								settings={query.data.settings}
								api={api}
								reload={async () => {
									const result = await query.refetch({ throwOnError: true });
									if (!result.data) throw Error();
								}}
							/>
							{query.data.stats && <Results stats={query.data.stats} />}
							<TurnResults turns={query.data.stats?.turns} />
							<AreaReviews rows={query.data.stats?.areas} />
							<JobReview review={query.data.stats?.secretary} />
							{query.data.stats?.secretary?.statementFailures ? (
								<p className="mt-3 text-sm">
									家計明細の読み取り失敗（過去24時間）　
									{query.data.stats.secretary.statementFailures}件
								</p>
							) : null}
							<ReminderReview review={query.data.stats?.review} />
							{query.data.stats && <ReleaseReview comparison={query.data.stats.comparison} />}
						</>
					) : query.isError ? (
						"設定を取得できませんでした。"
					) : (
						"読み込み中…"
					)}
				</div>
			)}
		</section>
	);
}

function WeatherRecord({ stats: s }: { stats: BriefingStats }) {
	const m = s.morningTrace;
	const w = s.weatherTrace;
	const f = s.weatherFetch;
	const morning = s.morningFetch;
	const stamp = (at: number) =>
		new Date(at + 9 * 3600000).toISOString().slice(5, 16).replace("T", " ");
	const reason: Record<string, string> = {
		ready: "取得成功",
		active: "取得中",
		missing: "保存した予報なし",
		unpublished: "未掲載",
		expired: "期限切れ",
		quiet: "対象時間外",
		failed: "取得・参照失敗",
		clear: "提案条件外",
		duplicate: "同じ提案を抑止",
		priority: "別の提案を優先",
		limited: "直近の提案により未評価",
		stale: "失効",
		sent: "送信済み",
		reserved: "送信結果不明",
		rejected: "送信拒否（旧記録）",
		refused: "送信拒否",
		denied: "認証・権限エラー",
	};
	return (
		<p>
			判定に使った取得記録　{f ? `${stamp(f.at)} ${reason[f.outcome]}` : "記録なし"}
			<br />
			{m && m.at !== w?.at && (
				<>
					朝の取得記録　{morning ? `${stamp(morning.at)} ${reason[morning.outcome]}` : "記録なし"}
					<br />
					朝の天気判定　{stamp(m.at)} {reason[m.reason === "selected" ? m.status : m.reason]}
					<br />
				</>
			)}
			天気の判定　
			{w ? (
				<>
					{stamp(w.at)} {reason[w.reason === "selected" ? w.status : w.reason]}
					{w.revision !== null && `（取得処理 第${w.revision}版）`}
				</>
			) : (
				"記録なし"
			)}
		</p>
	);
}
function Results({ stats: s }: { stats: BriefingStats }) {
	const reacted = s.helpful + s.later + s.dismiss;
	const rate = s.proposals ? Math.round((reacted * 100) / s.proposals) : null;
	const checks = s.checks;
	return (
		<section className="space-y-3 border-t pt-4 text-sm">
			<h2 className="font-bold">声かけの記録（過去30日）</h2>
			<p>記録した配信枠 {s.total}回</p>
			<p>
				まとめのみ {s.plain}通　まとめに提案を同梱 {s.bundled}通　追加の提案 {s.extra}通
			</p>
			<p>
				送信なし {s.skipped}回　送信拒否 {s.rejected}回　送信結果不明 {s.uncertain}回
			</p>
			{!!s.denied && <p>認証・権限エラー {s.denied}回　LINEの接続設定を確認してください。</p>}
			{s.rejected > 0 && s.rejectionDays !== undefined && (
				<p>
					改善相談の対象になった送信拒否の日数　{s.rejectionDays}日<br />
					天気を含む配信 {s.weatherRejected}回　その他 {s.otherRejected}回　内訳不明{" "}
					{s.rejected - s.weatherRejected - s.otherRejected}回<br />
					送信拒否の原因は特定できません。自動再送はしません。
				</p>
			)}
			<p>反応ボタン付きの提案 {s.proposals}件</p>
			{rate !== null && (
				<p>
					反応率 {rate}%（{reacted}件）　反応なし {s.proposals - reacted}件は未評価
				</p>
			)}
			<WeatherRecord stats={s} />
			{checks && (
				<p>
					公開情報の確認　取得成功 {checks.ready}回　未掲載 {checks.unpublished}回　取得失敗{" "}
					{checks.failed}回　失効 {checks.stale}回　保存済み情報の参照 {checks.reused}回
				</p>
			)}
			{s.secretary?.inferenceTurns !== undefined && s.secretary.inferenceTurns > 0 && (
				<p>
					LINEでAIを使った発言 {s.secretary.inferenceTurns}件　呼び出し {s.secretary.inferenceCalls}
					回（うち再試行 {s.secretary.retryCalls}回）
					<br />
					再試行を除いて5回以上呼び出した発言 {s.secretary.heavyTurns}
					件。計測済みのテキストのみ集計しています。
				</p>
			)}
			{s.secretary?.retriedTurns !== undefined && (
				<p>
					AIの再試行があった会話 {s.secretary.retriedTurns}件　うち再試行で通信が成功した会話{" "}
					{s.secretary.recoveredTurns}件
				</p>
			)}
			{s.secretary?.assetAvailable !== undefined && (
				<p>
					家計・支出の照会　集計あり {s.secretary.assetAvailable}件　データなし{" "}
					{s.secretary.assetEmpty}件　照会失敗 {s.secretary.assetFailures}件
					{s.secretary.assetLimited !== undefined && (
						<>
							<br />
							用途不明が半分以上の集計 {s.secretary.assetLimited}件　追加分析の見直し候補{" "}
							{s.secretary.assetFollowups}件<br />
							確認済みの利用10回以上で返金のない月を分類の対象にしています。見直し候補は追加質問で利用できた資産照会を使わなかった件数です。
						</>
					)}
				</p>
			)}
			{s.analysis !== undefined && (
				<p>
					{s.analysis
						? `現在の配備版で確認できた支出の追加質問 ${s.analysis.evaluated}件中、再照会漏れの疑い ${s.analysis.missed}件`
						: "現在の配備版で評価できる支出の追加質問はまだありません。"}
				</p>
			)}
			{s.secretary?.contextMisses !== undefined && s.secretary.initiativeMisses !== undefined && (
				<section className="space-y-1 border-t pt-3" aria-label="返信からの推定">
					<h3 className="font-bold">返信からの推定（過去30日）</h3>
					<p>
						伝えた情報の見落とし {s.secretary.contextMisses}件　調査や提案の不足{" "}
						{s.secretary.initiativeMisses}件
					</p>
					<p className="text-muted-foreground">
						本人の訂正からAIが推定した件数です。機能別の対応漏れとは重なる場合があります。
					</p>
				</section>
			)}
			<h3 className="font-bold">提案ボタンへの反応</h3>
			<Counts
				items={[
					["役立った", s.helpful],
					["あとで", s.later],
					["今回は不要", s.dismiss],
				]}
			/>
			<details className="text-muted-foreground">
				<summary className="cursor-pointer font-bold">提案を見送った理由</summary>
				<div className="mt-2 space-y-1">
					<p>
						候補なし {s.empty}回　条件外 {s.filtered}回
					</p>
					<p>予定をすべて取得できなかった回数 {s.calendarMissing}回</p>
					<p>重複・間隔などの制限 {s.suppressed}回</p>
					<p>
						AIの見送り {s.declined}回　判定失敗 {s.failed}回
					</p>
					<p>
						AI未設定 {s.unavailable}回　送信前に対象外 {s.stale}回
					</p>
					<p>
						提案オフ {s.disabled}回　理由不明 {s.unknownReason}回
					</p>
					<p>
						まとめのみと送信なしの計{s.plain + s.skipped}
						回が対象です。上限などで判定前に除外した枠は含みません。
					</p>
				</div>
			</details>
			{s.matched + s.unmatched > 0 && (
				<p>
					予定と話題を照合した{s.matched + s.unmatched}回のうち、関連付けできたのは{s.matched}
					回です。
				</p>
			)}
		</section>
	);
}

function TurnResults({ turns: t }: { turns: BriefingStats["turns"] }) {
	if (!t) return null;
	return (
		<details className="mt-4 space-y-2 border-t pt-4 text-sm">
			<summary className="font-bold">会話の診断（過去30日）</summary>
			<p>
				応答の見送り {t.observed}件　根拠不足 {t.incomplete}件
			</p>
			<p>最初に失敗した段階</p>
			<p>
				宛先・意図の判定 {t.routing}件　情報の取得 {t.read}件　回答 {t.answer}件　操作 {t.operation}
				件
			</p>
			<p>送信結果が不明 {t.delivery}件</p>
			<p className="text-muted-foreground">
				記録開始後の集計です。見送りには家族同士の会話が含まれます。再取得で回復した場合も最初の失敗に数えます。
			</p>
		</details>
	);
}
function AreaReviews({ rows }: { rows: BriefingStats["areas"] | undefined }) {
	return (
		<section className="mt-4 space-y-3 border-t pt-4 text-sm" aria-label="機能別の振り返り">
			<h2 className="font-bold">機能別の振り返り（過去30日）</h2>
			{!rows ? (
				<p>振り返りを取得できませんでした。</p>
			) : !rows.length ? (
				<p>集計できる依頼はまだありません。</p>
			) : (
				<>
					<table className="w-full text-right tabular-nums">
						<thead>
							<tr>
								<th className="text-left">機能</th>
								<th>利用・返信</th>
								<th>返信なし</th>
								<th>未使用</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((r) => (
								<tr className="border-t" key={r.area}>
									<th className="py-2 text-left font-medium">{r.label}</th>
									<td>{r.handled}</td>
									<td>{r.silent}</td>
									<td>{r.unused}</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className="text-muted-foreground">
						未使用は、返信はあっても必要と判定した機能を呼ばなかった件数です。「利用・返信」は機能の呼び出しや通常の返信を示し、正答や処理の完了までは保証しません。確認待ちや送信結果が不明な場合は除きます。
					</p>
				</>
			)}
		</section>
	);
}
function VerificationStops({ review: r }: { review: NonNullable<BriefingStats["secretary"]> }) {
	const unknown = r.incomplete - r.insufficient - r.malformed - r.disallowed - r.exhausted;
	return (
		<div className="space-y-1 text-muted-foreground">
			<h3 className="font-bold">条件未達の内訳</h3>
			<p>
				根拠不足 {r.insufficient}件　追加確認の上限 {r.exhausted}件
			</p>
			<p>
				判定の形式不正 {r.malformed}件　参照先の誤り {r.disallowed}件
			</p>
			{unknown > 0 && <p>理由の記録なし {unknown}件</p>}
			<p>根拠不足や上限での停止は改善相談の対象にしません。</p>
		</div>
	);
}
function JobReview({ review: r }: { review: BriefingStats["secretary"] | undefined }) {
	return (
		<section aria-label="おしごとの振り返り" className="mt-4 space-y-3 border-t pt-4 text-sm">
			<h2 className="font-bold">おしごとの振り返り（過去30日）</h2>
			{!r ? (
				<p>振り返りを取得できませんでした。</p>
			) : (
				<>
					<Counts
						items={[
							["完了", r.completed],
							["条件未達", r.incomplete],
							["その他の失敗", r.failed],
						]}
					/>
					{r.incomplete > 0 && <VerificationStops review={r} />}
					<p>
						完了のうち検証済み {r.verified}件　再計画したおしごと {r.replanned}件
					</p>
					<p className="text-muted-foreground">
						終了した複数工程のおしごとが対象です。再計画には未達・失敗も含みます。
					</p>
				</>
			)}
		</section>
	);
}
function ReminderReview({ review: r }: { review: ReminderReviewStats | null | undefined }) {
	return (
		<section
			aria-label="単発リマインダーの振り返り"
			className="mt-4 space-y-3 border-t pt-4 text-sm"
		>
			<h2 className="font-bold">単発リマインダーの振り返り（過去30日）</h2>
			{!r ? (
				<p>振り返りを取得できませんでした。</p>
			) : (
				<>
					<p>
						依頼と判定 {r.requests}件　<strong>対応漏れの疑い {r.missed}件</strong>
					</p>
					{r.missed > 0 && (
						<dl className="divide-y rounded-xl bg-secondary px-3">
							{(
								[
									["返信なし", r.silent],
									["説明のみ", r.plain],
								] as const
							).map(([label, count]) => (
								<div className="flex items-center justify-between gap-2 py-2" key={label}>
									<dt>{label}</dt>
									<dd className="flex items-center gap-2 font-bold tabular-nums">
										{count >= 2 && (
											<span className="rounded-full bg-background px-2 py-1 text-xs text-primary">
												繰り返し
											</span>
										)}
										{count}件
									</dd>
								</div>
							))}
						</dl>
					)}
					<p className="text-muted-foreground">
						判定待ち {r.pending}件　判定・結果不明 {r.uncertain}件
					</p>
					{r.confirmations === 0 ? (
						<p>再確認の送信記録はありません。</p>
					) : (
						<>
							<h3 className="font-bold">再確認の結果</h3>
							<Counts
								items={[
									["確認送信", `${r.confirmations}通`],
									["引用返信", `${r.quoted}件`],
									["登録完了", `${r.registered}件`],
								]}
							/>
							<p>
								役立った {r.helpful}件　あとで {r.later}件　今回は不要 {r.dismiss}件
							</p>
							<p className="text-muted-foreground">
								登録完了は、確認メッセージに引用返信して登録できた件数です。ボタンの反応は含みません。
							</p>
						</>
					)}
				</>
			)}
		</section>
	);
}

function Counts({ items }: { items: [string, string | number][] }) {
	return (
		<dl className="grid grid-cols-3 gap-2 text-center">
			{items.map(([label, n]) => (
				<div className="rounded-xl bg-secondary py-2" key={label}>
					<dt>{label}</dt>
					<dd className="text-lg font-bold">{n}</dd>
				</div>
			))}
		</dl>
	);
}

function settingsPatch(p: Preferences, settings: Preferences) {
	const { station, walkMinutes, district, ...patch } = p;
	return {
		...patch,
		...(station === settings.station ? {} : { station }),
		...(walkMinutes === settings.walkMinutes ? {} : { walkMinutes }),
		...(district === settings.district ? {} : { district }),
	};
}
