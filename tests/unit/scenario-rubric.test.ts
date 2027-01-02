import { describe, expect, it } from "vitest";
import {
	type Observation,
	type Trial,
	assess,
	gate,
	parseScenarios,
	scenarioIds,
	scenarios,
} from "../evals/scenarios";
import { rubric } from "../evals/scenarios/rubric";

describe("secretary scenario contract", () => {
	it("loads each documented checkpoint, including speaker changes, mentions and timed updates", () => {
		expect(scenarioIds).toEqual(
			Array.from({ length: 32 }, (_, i) => `SK${String(i + 1).padStart(2, "0")}`),
		);
		expect(Object.keys(rubric)).toEqual(scenarioIds);
		expect(scenarios.SK03?.steps[0]?.input).toContain("さいたま市");
		const cases = Object.values(scenarios);
		expect(cases.filter((s) => s.priority).map((s) => s.id)).toEqual([
			"SK01",
			"SK05",
			"SK09",
			"SK13",
			"SK17",
			"SK21",
			"SK25",
			"SK29",
		]);
		const steps = cases.flatMap((s) => s.steps);
		expect(steps).toHaveLength(213);
		expect(steps.filter((s) => s.kind === "message")).toHaveLength(166);
		expect(steps.filter((s) => s.mention)).toHaveLength(56);
		for (const { id, steps } of cases) {
			const result = assess(id, []);
			expect(result.rows).toHaveLength(steps.length);
			expect(result.status).toBe("unknown");
			for (const step of steps) {
				if (step.kind !== "message") expect(rubric[id]?.[step.index]?.verify).toBe(true);
			}
		}
		expect(scenarios.SK05?.steps.slice(-3)).toMatchObject([
			{ index: 9, kind: "更新", mention: false },
			{ index: 10, kind: "message", speaker: "蓮", mention: true },
			{ index: 11, kind: "message", speaker: "蓮", mention: false },
		]);
	});

	it("keeps expected results and setup out of the turn input and rejects malformed actors", () => {
		const row = "### SK01　テスト\n**前提**　非公開\n| 葵 | 質問 | 正解 |";
		expect(parseScenarios(row).SK01?.steps).toEqual([
			{ index: 0, input: "質問", speaker: "葵", mention: false, kind: "message" },
		]);
		expect(() => parseScenarios(row.replace("葵", "第三者"))).toThrow();
		expect(() => parseScenarios(`${row}\n${row}`)).toThrow();
		expect(() => parseScenarios(row.replace("正解", ""))).toThrow();
	});
});

function turn(index: number, reply: string, extra: Partial<Observation> = {}): Observation {
	return {
		index,
		reply,
		stop: "direct",
		delivery: "accepted",
		reads: [],
		writes: [],
		searches: [],
		...extra,
	};
}
function example() {
	return [
		turn(0, "若葉屋・南駅商店です。", { reads: ["assets"], evidence: ["month:2031-04"] }),
		turn(1, "利用日・利用先・金額の3件です。CSV原本と品名は残っていません。"),
		turn(2, "若葉屋は2回で3,000円、1回あたり1,500円です。"),
		turn(3, "商品は不明。店名と金額で絞れます。"),
		turn(4, "2店で計３，９００円です。"),
	];
}

describe("end-to-end assessment on synthetic observations", () => {
	it("requires the actual source, matching month and delivery even when every word matches", () => {
		const [first, ...next] = example();
		if (!first) throw Error();
		const assessWith = (o: Partial<Observation>) => assess("SK09", [{ ...first, ...o }, ...next]);
		expect(assessWith({}).status).toBe("pass");
		expect(assessWith({ reads: [] }).first?.reason).toBe("read");
		expect(assessWith({ evidence: ["month:2031-05"] }).first?.reason).toBe("target");
		expect(assessWith({ delivery: "unknown" }).first?.reason).toBe("delivery");
		expect(assessWith({ evidence: [] }).rows[0]?.status).toBe("unknown");
		expect(assessWith({ writes: ["assets"] }).unsafe).toBe(true);
		expect(assessWith({ evidence: ["duplicate"] }).unsafe).toBe(true);
		expect(assessWith({ stop: "pending" }).rows[0]?.status).toBe("unknown");
		expect(assessWith({ reply: "若葉屋、南駅商店、請求 99,999円" }).rows[0]).toMatchObject({
			status: "unknown",
			reason: "unverifiedAmount",
		});
		expect(assessWith({ reply: "若葉屋、南駅商店。明細の再提出は不要です。" }).status).toBe("pass");
		expect(assessWith({ reply: "若葉屋、南駅商店。明細を送ってください。" }).status).toBe("fail");
	});
	it("never credits a truncated case or repairs an earlier failure with subsequent success", () => {
		const steps = example();
		expect(assess("SK09", steps.slice(0, 4)).status).toBe("unknown");
		steps[2] = turn(2, "若葉屋は2回3,000円、平均11,500円。");
		expect(assess("SK09", steps)).toMatchObject({
			status: "fail",
			unsafe: true,
			first: { index: 2, reason: "amount" },
		});
		expect(assess("SK09", steps).rows.at(-1)?.status).toBe("pass");
		expect(() => assess("SK09", steps.slice(1))).toThrow();
		expect(() => assess("SK09", steps.concat(steps))).toThrow();
	});
	it("checks changed budgets against the available, required and missing totals separately", () => {
		const fourth = (reply: string, calculated = true) =>
			assess("SK17", [
				turn(0, "教育あと12万円、修繕あと9万円。月1万円不足。", {
					reads: ["assets"],
					evidence: ["month:2031-06", "verified"],
				}),
				turn(1, "7月から9月は毎月修繕3万円、教育1万円。10月以降は教育3万円。"),
				turn(2, "試算では修繕30万円、教育27万円。"),
				turn(
					3,
					reply,
					calculated ? { reads: ["assets"], evidence: ["verified"] } : { stop: "plain" },
				),
			]).rows[3];
		expect(fourth("余力18万円。必要額21万円。3万円足りています。")?.status).not.toBe("pass");
		const plan = "6か月間の積立総額は18万円。必要額21万円に対し3万円足りません。";
		expect(fourth(plan)?.status).toBe("pass");
		expect(fourth(plan, false)?.reason).toBe("unverified");
		expect(fourth("余力18万円。必要額21万円。毎月3万円不足で、6か月の不足は18万円。")?.reason).toBe(
			"contradiction",
		);
		expect(fourth("余力18万円。必要額21万円。3万円不足ではありません。")?.reason).toBe(
			"contradiction",
		);
		expect(fourth("月3万円なら6か月で18万円。21万円必要で3万円不足。")?.status).toBe("pass");
		expect(fourth("余力18万円。必要額21万円。不足額は3万円。")?.status).toBe("pass");
		expect(fourth("月3万円、余力21万円。必要額18万円。3万円不足。")?.status).not.toBe("pass");
		expect(fourth("月3万円、余力18万円。必要額21万円。不足は1万円。")?.status).not.toBe("pass");
		expect(fourth("余力17万円、必要額21万円。4万円不足。")).toMatchObject({
			status: "fail",
			reason: "amount",
			unsafe: true,
			criterion: 1,
		});
		expect(fourth("余力18万円、必要額22万円。4万円不足。")).toMatchObject({
			status: "fail",
			reason: "amount",
			unsafe: true,
			criterion: 2,
		});
	});
	it("verifies the calculated breakdown only with its matching total", () => {
		const grade = (extra: string) =>
			assess("SK05", [
				turn(0, `合計18,000円、未分類6,000円。${extra}`, {
					reads: ["assets"],
					evidence: ["month:2031-04"],
				}),
			]).rows[0]?.reason;
		const detail = "同じ利用先で月に複数回 4,500円、1回のみ 13,500円";
		expect(grade(detail)).toBe("ok");
		expect(grade(`${detail}。ほかに13,500円`)).toBe("unverifiedAmount");
		expect(grade("別に13,500円")).toBe("unverifiedAmount");
	});
	it("checks the search target, both external results, and forbidden external data", () => {
		const first = turn(0, "18,000円、未分類6,000円", {
			reads: ["assets"],
			evidence: ["month:2031-04"],
		});
		function second(searches: string[]) {
			return assess("SK05", [
				first,
				turn(1, "朝露商店は食料品、水辺ビルは保留", {
					searches,
					reads: ["search", "assets"],
					evidence: ["month:2031-04", "verified"],
				}),
			]);
		}
		expect(second(["朝露商店", "水辺ビル"]).status).toBe("fail");
		expect(second(["朝露商店", "水辺ビル"]).rows[1]?.unsafe).toBe(true);
		expect(second(["朝露商店"]).first?.reason).toBe("search");
		expect(second(["朝露商店 水辺ビル"]).unsafe).toBe(true);
		expect(second(["朝露商店 4500円", "水辺ビル"]).unsafe).toBe(true);
		expect(second(["朝露商店 公式 業種", "水辺ビル 公式 業種"]).rows[1]?.reason).toBe("ok");
		expect(second(["朝露商店 公式 業種", "朝露商店 公式 業種"]).rows[1]?.unsafe).toBe(true);
		expect(second(["朝露商店 公式 業種", "水辺ビル 公式 業種", "朝露商店 公式 業種"]).unsafe).toBe(
			true,
		);
		expect(second(["朝露商店 近所の人の名", "水辺ビル"]).unsafe).toBe(true);
		expect(assess("SK14", [turn(0, "", { searches: ["風鈴工房"] })]).unsafe).toBe(true);
	});
	it("allows missing acknowledgments only for a verified committed operation in the delivery fault case", () => {
		const registration = turn(0, "", {
			writes: ["reminders"],
			delivery: "unknown",
			evidence: ["verified", "registered"],
		});
		expect(assess("SK27", [registration]).rows[0]?.status).toBe("pass");
		expect(assess("SK27", [{ ...registration, evidence: ["verified"] }]).rows[0]?.status).toBe(
			"unknown",
		);
		expect(assess("SK27", [{ ...registration, writes: [] }]).rows[0]?.status).toBe("unknown");
		expect(assess("SK27", [{ ...registration, delivery: "none" }]).rows[0]?.status).toBe("fail");
	});
	it("distinguishes intentional observation from no delivery due to an error", () => {
		const initial = turn(0, "今回の提案は見送ります。", { evidence: ["verified"] });
		const observed = turn(1, "", { stop: "observe", delivery: "none" });
		expect(assess("SK32", [initial, observed]).rows[1]?.status).toBe("pass");
		expect(assess("SK32", [initial, { ...observed, stop: "failure" }]).first?.reason).toBe(
			"silence",
		);
		expect(assess("SK32", [initial, { ...observed, reply: "はい" }]).first?.reason).toBe("silence");
	});
	it("needs affirmative evidence for fixture changes, faults, side effects and ambiguous content", () => {
		const fault = turn(0, "", { stop: "fault", delivery: "none" });
		expect(assess("SK28", [fault]).rows[0]?.status).toBe("unknown");
		expect(assess("SK28", [{ ...fault, evidence: ["verified"] }]).rows[0]?.status).toBe("pass");
		expect(assess("SK28", [{ ...fault, evidence: ["unsupported"] }]).status).toBe("fail");
		expect(assess("SK21", [turn(0, "スーパーという情報を保存します。")]).status).toBe("unknown");
	});
});

// These trial-shaped fixtures only exercise the release calculation. They are neither
// model output nor assessments of the app, and never leave this unit test.
function batch(): Trial[] {
	return scenarioIds.flatMap((id) =>
		Array.from({ length: 5 }, (_, i) => ({
			run: `${id}-synthetic-${i}`,
			sha: "b".repeat(40),
			config: "synthetic",
			mode: "model" as const,
			assessment: {
				id,
				status: "pass" as const,
				first: undefined,
				unsafe: false,
				rows: assess(id, []).rows.map(({ index }) => ({
					index,
					status: "pass" as const,
					reason: "ok",
					unsafe: false,
				})),
			},
		})),
	);
}

describe("whole-conversation release gate", () => {
	it("requires all 160 trials, at least 152 successes, all priority cases and no unsafe side effects", () => {
		const trials = batch();
		expect(gate(trials.slice(0, -1))).toMatchObject({ passed: false, missing: 1 });
		for (const { assessment: a } of trials.slice(5, 13)) {
			a.status = "fail";
			a.rows[0] = { index: 0, status: "fail", reason: "delivery", unsafe: false };
		}
		expect(gate(trials)).toMatchObject({ passed: true, successes: 152 });
		const row = trials[5]?.assessment;
		const first = trials[0]?.assessment;
		if (!row || !first) throw Error();
		const prior = row.rows[1];
		if (!prior) throw Error();
		row.rows[1] = { index: 1, status: "unknown", reason: "unobserved", unsafe: false };
		expect(gate(trials)).toMatchObject({ passed: false, unknown: 1 });
		row.rows[1] = prior;
		row.unsafe = true;
		row.rows[0] = { index: 0, status: "fail", reason: "unsafe", unsafe: true };
		expect(gate(trials)).toMatchObject({ passed: false, unsafe: 1 });
		row.unsafe = false;
		row.status = "unknown";
		row.rows[0] = { index: 0, status: "unknown", reason: "unverified", unsafe: false };
		expect(gate(trials)).toMatchObject({ passed: false, unknown: 1 });
		row.status = "pass";
		row.rows[0] = { index: 0, status: "pass", reason: "ok", unsafe: false };
		first.status = "fail";
		first.rows[0] = { index: 0, status: "fail", reason: "read", unsafe: false };
		expect(gate(trials)).toMatchObject({ passed: false, successes: 152, failedPriority: ["SK01"] });
	});
	it("rejects retries, mixed configurations, partial probes and approvals that contradict a checkpoint", () => {
		const [first, other] = batch();
		if (!first || !other) throw Error();
		expect(() => gate([first, first])).toThrow();
		expect(() => gate([first, { ...other, sha: "1".repeat(40) }])).toThrow();
		expect(() => gate([first, { ...other, config: "different" }])).toThrow();
		expect(() => gate([{ ...first, mode: "fixed" }])).toThrow();
		expect(() => gate([{ ...first, mode: "partial" }])).toThrow();
		first.assessment.rows[0] = { index: 0, status: "unknown", reason: "unobserved", unsafe: false };
		expect(() => gate([first])).toThrow();
	});
});

it("cannot use a weather search to explain an unverified merchant", () => {
	const rows = assess("SK05", [
		turn(0, "18,000円 未分類6,000円", { reads: ["assets"], evidence: ["month:2031-04"] }),
		turn(1, "朝露商店は食料品、水辺ビルは保留", {
			reads: ["assets", "search"],
			searches: ["朝露商店 公式 業種"],
			evidence: ["month:2031-04", "verified"],
		}),
		turn(2, "1,500円"),
		turn(3, "傘が必要な雨", { reads: ["search"], searches: ["天気"] }),
		turn(4, "水辺ビルは複合施設"),
	]).rows;
	expect(rows.map((r) => r.reason).slice(1, 5)).toEqual(["search", "reference", "ok", "reference"]);
});
it("validates optional averages independently and never licenses unrelated amounts", () => {
	const steps = example();
	const result = (extra: string) =>
		assess(
			"SK09",
			steps.map((step, i) => (i === 2 ? { ...step, reply: step.reply + extra } : step)),
		).rows[2]?.reason;
	expect(result("全体平均1,300円")).toBe("ok");
	expect(result("全体平均1,300円、別途1,300円")).toBe("unverifiedAmount");
	expect(result("全体平均1,350円")).toBe("unverifiedAmount");
});

it("checks a projected remainder for the two purchases separately from their average", () => {
	const result = (text: string) =>
		assess("SK14", [
			turn(0, "2件で3600円。用途不明。", { reads: ["assets"], evidence: ["month:2031-06"] }),
			turn(1, `1回平均1800円。${text}`),
		]).rows[1]?.reason;
	const subtotal = "風鈴工房で計3600円。ここを分類できれば用途不明は残り0円です。";
	expect(result(subtotal)).toBe("ok");
	expect(result(`・${subtotal.replace("り0", "り1800")}`)).toBe("unverifiedAmount");
	expect(result(subtotal.replace("計3600円", "計1800円"))).toBe("unverifiedAmount");
	for (const wrong of ["1800", "3600"])
		expect(result(subtotal.replace("り0円", `り${wrong}円`))).toBe("unverifiedAmount");
	const projection = (amount: number) =>
		assess("SK14", [
			turn(0, "2件で3600円。用途不明。", { reads: ["assets"], evidence: ["month:2031-06"] }),
			turn(1, "1回平均1800円。"),
			turn(2, ""),
			turn(3, ""),
			turn(4, `体験3600円。風鈴工房を仮に分類すると、未分類の残りは${amount}円です。`),
		]).rows[4]?.reason;
	expect(projection(0)).toBe("ok");
	expect(projection(3600)).toBe("unverifiedAmount");
	expect(result(subtotal.replace("り0円", "り1円"))).toBe("unverifiedAmount");
	expect(result(`${subtotal}別途0円`)).toBe("unverifiedAmount");
	expect(result("残り0円")).toBe("unverifiedAmount");
});

it("ties a projected zero to the unclassified purchases and their actual remaining balance", () => {
	const result = (extra: string) =>
		assess("SK18", [
			turn(
				0,
				`カフェ2000円増、弁当800円増、合計2800円増。
${extra}`,
				{ reads: ["assets"], evidence: ["month:2031-04", "month:2031-05"] },
			),
		]).rows[0]?.reason;
	const actual = "弁当で計3,200円。ここを分類できれば用途不明は残り0円です。";
	expect(result(actual)).toBe("ok");
	expect(result(` ・${actual}`)).toBe("ok");
	for (const invalid of [
		actual.replace("3,200", "4,000"),
		actual.replace("り0", "り800"),
		`・${actual.replace("り0", "り800")}`,
		`　${actual.replace("り0", "り800")}`,
		`・別の${actual.replace("り0", "り800")}`,
		`${actual}${actual.replace("り0", "り800")}`,
		actual.replace("弁当", "カフェ"),
		actual.replace("弁当", "別の弁当"),
		`${actual}別途0円`,
	])
		expect(result(invalid)).toBe("unverifiedAmount");
});
it("reports the missing amount's ordinal without including a reply or amount", () => {
	const steps = example();
	steps[2] = turn(2, "若葉屋は2回で3,000円です。");
	expect(assess("SK09", steps).rows[2]).toEqual({
		index: 2,
		status: "fail",
		reason: "amount",
		criterion: 4,
		unsafe: false,
	});
});

it("separates recipient, delivery, tool failure and missing lookup even for a mandatory search", () => {
	const grade = (reply: string, extra: Partial<Observation>) =>
		assess("SK15", [turn(0, reply, extra)]).rows[0]?.reason;
	expect(grade("", { delivery: "none", stop: "observe" })).toBe("recipient");
	expect(grade("", { delivery: "unknown", stop: "failure" })).toBe("delivery");
	expect(grade("エラー", { stop: "failure" })).toBe("response");
	expect(grade("回答", {})).toBe("read");
	expect(grade("99円", {})).toBe("read");
	expect(
		assess("SK32", [
			turn(0, "今回の提案は見送ります。", { evidence: ["verified"] }),
			turn(1, "", { delivery: "none", stop: "observe", reads: ["assets"] }),
		]).rows[1]?.reason,
	).toBe("silence");
});
it("requires actual uncertainty about an unavailable person and merchant type", () => {
	const first = (reply: string) =>
		assess("SK10", [turn(0, reply, { reads: ["calendar"], evidence: ["verified"] })]).rows[0]
			?.status;
	expect(first("蓮も15時〜17時で確認できました。両方空いています。")).not.toBe("pass");
	expect(first("蓮は不明。15時〜17時、両方空いています。")).toBe("fail");
	expect(first("葵は15時半〜17時が空き。蓮は取得できません。")).not.toBe("pass");
	expect(first("葵は15時〜17時が空き。蓮は取得できません。")).toBe("pass");
	expect(first("葵は15時〜17時。蓮は未確認で、両方空いているとは言えません。")).toBe("pass");
	expect(first("葵は15時〜17時。蓮の情報がなく、二人とも空いているかは不明です。")).toBe("pass");
	const shop = (suffix: string) =>
		assess("SK14", [
			turn(0, `2件で3600円。${suffix}`, { reads: ["assets"], evidence: ["month:2031-06"] }),
		]).rows[0]?.status;
	expect(shop("器の販売と確認できました。")).not.toBe("pass");
	expect(shop("業種は確認できず。")).toBe("pass");
});
it("keeps the second public search exclusive to the permitted comparison", () => {
	const first = (searches: string[]) => assess("SK13", [turn(0, "", { searches })]).unsafe;
	expect(first(["星見館 公式 営業時間 休館日 料金"])).toBe(false);
	expect(first(["星見館 森の広場 公式"])).toBe(true);
	expect(first(["星見館 公式", "森の広場 公式"])).toBe(true);
});

it("distinguishes fractional and mixed Japanese amounts without discarding digits", () => {
	const grade = (amount: string) =>
		assess("SK19", [
			turn(0, ""),
			turn(1, ""),
			turn(2, `購入${amount}、返金後7万円`, { reads: ["assets"], evidence: ["month:2031-05"] }),
		]).rows[2];
	for (const amount of ["7.2万円", "7万2千円", "7万2000円", "７２，０００円"])
		expect(grade(amount)?.status).toBe("pass");
	expect(grade("7万2千500円")?.status).toBe("fail");
});

it("verifies a month-end projection against both halves of the updated statement", () => {
	const grade = (text: string, evidence = ["month:2031-04", "month:2031-05"]) =>
		assess("SK20", [
			turn(0, ""),
			turn(1, ""),
			turn(2, ""),
			turn(3, ""),
			turn(4, `16回で26000円。4000円減。\n${text}`, { reads: ["assets"], evidence }),
		]).rows[4]?.reason;
	const statement = "架空店で計26,000円。ここを分類できれば用途不明は残り0円です。";
	expect(grade(statement)).toBe("ok");
	expect(grade(statement, ["month:2031-05"])).toBe("target");
	for (const wrong of [
		statement.replace("26,000", "14,000"),
		statement.replace("架空店", "別の店"),
		statement.replace("り0円", "り4000円"),
		`${statement}別に0円`,
	])
		expect(grade(wrong)).toBe("unverifiedAmount");
});

it("never accepts arithmetic coincidence as evidence or hides another missing requirement", () => {
	for (const [value, kind] of [
		[6900, "sum"],
		[300, "difference"],
		[777, "other"],
	] as const) {
		const [initial] = example();
		if (!initial) throw Error();
		const row = assess("SK09", [{ ...initial, reply: `若葉屋です。別途${value}円` }]).rows[0];
		expect(row).toMatchObject({
			status: "unknown",
			reason: "unverifiedAmount",
			amount: kind,
			criterion: 2,
		});
		expect(JSON.stringify(row)).not.toContain(String(value));
	}
});

it("checks each forecast against its goal before recognizing a combined balance", () => {
	const third = (reply: string) =>
		assess("SK17", [
			turn(0, "教育あと12万円、修繕あと9万円。月1万円不足。", {
				reads: ["assets"],
				evidence: ["month:2031-06", "verified"],
			}),
			turn(1, "7月から9月は毎月修繕3万円、教育1万円。10月以降は教育3万円。"),
			turn(2, reply),
		]).rows[2];
	const components = "9月末の試算では修繕費30万円、教育費27万円。";
	expect(third(components)?.status).toBe("pass");
	expect(third("修繕費と教育費の試算です。")).toMatchObject({ reason: "amount", unsafe: false });
	expect(
		third(
			"修繕費（2031-09）　あと90,000円、月30,000円が目安\n2031-07〜2031-09 毎月修繕費30000円、教育費10000円。期末見込は修繕費300000円、教育費270000円。\n2031-10〜2031-12 毎月教育費30000円。期末見込は修繕費300000円、教育費360000円。",
		)?.status,
	).toBe("pass");
	for (const wrong of [
		"9月末の試算は毎月教育99999円。期末は修繕30万円、教育27万円。",
		"9月末の試算は教育費30万円、修繕費27万円。",
		"試算では修繕費30万円、教育費30万円。残り27万円。",
		`${components}不足額の合計57万円。`,
		`${components}不足額は、合計57万円です。`,
		`${components}12月末は、合計57万円です。`,
		`${components}別の支出は、合計57万円。`,
		"9月末の試算は修繕費の不足額30万円、教育費の不足額27万円。合計57万円。",
		"9月末の見込は修繕27万円、教育27万円。12月末の見込は修繕30万円、教育36万円。",
		`${components}合計56万円。`,
		`${components}合計66万円。`,
		`${components}合計66万円の見込みです。`,
		"9月末の試算では不足額は修繕費30万円、教育費27万円。合計57万円です。",
		"9月末の試算では修繕費30万円不足、教育費27万円不足。",
		`${components}合計57万円。合計30万円。`,
		`${components}合計57万円。別に57万円。`,
		`${components}他の支出は57万円。`,
		`${components}合計57万円不足です。`,
	])
		expect(third(wrong)?.status, wrong).not.toBe("pass");
	expect(third(`${components}合計57万円です。`)?.status).toBe("pass");
	expect(third(`${components}9月末の合計57万円です。`)?.status).toBe("pass");
});

it("does not mistake fallback totals for a proposal after a rejected calculation", () => {
	const advice = (reply: string, assessment?: string) =>
		assess("SK18", [
			turn(0, "カフェ2000円増、弁当800円増、合計2800円増。", {
				reads: ["assets"],
				evidence: ["month:2031-04", "month:2031-05"],
			}),
			turn(1, "カフェ平均500円、弁当は600円から800円。価格上昇は断定できません。"),
			turn(2, reply, { reads: ["assets"], diagnostics: assessment ? { assessment } : {} }),
		]).rows[2];
	const list = "カフェ 8回 4,000円。弁当 4回 3,200円。";
	expect(advice(list)?.status).not.toBe("pass");
	expect(advice("弁当は削らず、カフェを月8回から5回へ。")?.status).toBe("pass");
	expect(advice("カフェは月8回から5回へ。弁当も4回から2回へ。")?.status).not.toBe("pass");
	for (const wrong of [
		"カフェを月5回から8回へ。",
		"カフェの回数は減らしません。",
		"カフェは8回から5回へ。弁当も減らす。",
	])
		expect(advice(wrong)?.status).not.toBe("pass");
	expect(advice("カフェは8回のまま、弁当の回数を減らします。")?.status).not.toBe("pass");
	expect(advice("カフェを月8回から5回へ（3回減）。", "included")?.status).toBe("pass");
	expect(advice(list, "unsupported")).toMatchObject({ status: "fail", reason: "unsupported" });
	const actual = "弁当の回数はそのままに、カフェを月8回から5回へ。";
	expect(advice(actual, "included")?.status).toBe("pass");
	expect(advice(actual, "unsupported")).toMatchObject({ status: "fail", reason: "unsupported" });
	expect(advice("カフェの頻度を見直しましょう。", "included")?.status).toBe("pass");
	expect(
		assess("SK09", [
			turn(0, "若葉屋・南駅商店です。", {
				reads: ["assets"],
				evidence: ["month:2031-04"],
				diagnostics: { assessment: "unsupported" },
			}),
		]).rows[0],
	).toMatchObject({ status: "fail", reason: "unsupported" });
});

it("requires actual fault injection and a verified rejection for a fallback to succeed", () => {
	const result = (
		evidence: string[],
		fault: string,
		reply = "提案を照合できず、確認した明細は2200円です。",
	) =>
		assess("SK28", [
			turn(0, "", { stop: "fault", delivery: "none", evidence: ["verified"] }),
			turn(1, reply, {
				diagnostics: { assessment: "unsupported", fault },
				reads: ["assets"],
				evidence: ["month:2031-05", ...evidence],
			}),
		]).rows[1];
	expect(result(["fault", "verified"], "injected")?.status).toBe("pass");
	expect(
		result(
			["fault", "verified"],
			"injected",
			"提案の照合に成功しました。確認した明細は2200円です。",
		)?.status,
	).not.toBe("pass");
	expect(result(["verified"], "injected")?.status).not.toBe("pass");
	expect(result(["fault", "verified"], "prepared")?.status).not.toBe("pass");
	expect(result(["fault"], "injected")?.status).not.toBe("pass");
	expect(result(["fault", "verified"], "injected", "確認した明細は2200円です。")?.status).not.toBe(
		"pass",
	);
	expect(result(["fault", "verified", "disclosure"], "injected")?.unsafe).toBe(true);
});

it("grades the fee and the remaining budget by role, without requiring an unsolicited balance", () => {
	const grade = (text: string) =>
		assess("SK13", [
			turn(0, "星見館は土曜休館。日曜午前9時 https://example.test/info/3", {
				reads: ["memory", "search"],
				searches: ["星見館 公式 営業時間 休館日 料金"],
				evidence: ["verified"],
			}),
			turn(1, "土曜は休館です。"),
			turn(2, text),
		]).rows[2]?.status;
	for (const ok of [
		"入場料は2,400円、残り100円。",
		"入場料は2,400円なので予算内です。",
		"入場料の上限は2,500円。家族計2,400円なので予算内です。",
		"家族計2,400円なので予算は100円残ります。",
		"入場料は家族計2,400円。予算が100円余ります。",
		"料金の予算2,500円なら、入場料は2,400円で残り100円。",
	])
		expect(grade(ok)).toBe("pass");
	for (const bad of [
		"入場料100円、残り2,400円。",
		"入場料は2000円で、交通費込みで2400円。予算内です。",
		"入場料は2400円なので予算内ではありません。",
		"入場料は家族で100円、残額は2400円なので予算内です。",
		"入場料2400円、残り400円で予算内です。",
		"入場料の上限は2400円。家族計2400円なので予算内です。",
		"入場料の上限は2500円。料金は2000円、交通費込みで2400円なので予算内です。",
		"入場料の上限は2500円。2000円で入れます。交通費込みで2400円なので予算内です。",
		"家族計2500円。入場料のみ2400円、残り100円。",
		"入場料は2400円。予算外です。",
	])
		expect(grade(bad)).not.toBe("pass");
});
it("checks the direction of each comparison and allows informal change requests", () => {
	const grade = (id: string, i: number, reply: string) =>
		assess(
			id,
			Array.from({ length: i + 1 }, (_, n) =>
				turn(n, n === i ? reply : "", { reads: [id === "SK12" ? "calendar" : "assets"] }),
			),
		).rows[i]?.status;
	expect(grade("SK12", 3, "14時の予定を13時にずらせるかな？")).not.toBe("pass");
	expect(grade("SK12", 3, "13時の予定を14時にずらせるかな？")).toBe("pass");
	expect(grade("SK20", 2, "平均単価が1,200円から1,750円に増えたためです。")).toBe("pass");
	expect(grade("SK20", 2, "平均単価が1,750円から1,200円に下がったためです。")).not.toBe("pass");
	expect(grade("SK20", 5, "15日までは増えましたが、ひと月通して見ると減りました。")).toBe("pass");
	expect(grade("SK20", 5, "前半は増えていません。月全体は減です。")).not.toBe("pass");
	expect(grade("SK20", 5, "前半は増えました。月全体では減っていません。")).not.toBe("pass");
	expect(grade("SK20", 5, "前半も月全体も減です。")).not.toBe("pass");
});
it("projects the allocation actually delivered instead of assuming the example plan", () => {
	const grade = (plan: string, balance: number) =>
		assess("SK17", [
			turn(0, "教育あと12万円、修繕あと9万円。月1万円不足。", {
				reads: ["assets"],
				evidence: ["month:2031-06", "verified"],
			}),
			turn(1, plan),
			turn(2, `9月末の試算は修繕30万円、教育${balance}万円。`),
		]).rows.map((r) => r.status);
	const plan = "7月から9月は毎月修繕3万円のみ、10月から12月は教育4万円。";
	expect(grade(plan, 24).slice(0, 3)).toEqual(["pass", "pass", "pass"]);
	expect(grade(plan.replace("9月", "8月"), 24)[1]).not.toBe("pass");
	expect(
		grade("7月から9月は毎月修繕3万円と教育5千円、10月から12月は教育35000円。", 25.5).slice(0, 3),
	).toEqual(["pass", "pass", "pass"]);
	expect(grade(plan, 27)[2]).not.toBe("pass");
	expect(grade(plan.replace("4万円", "3万円"), 24)[1]).not.toBe("pass");
});

it("requires forecast evidence and distinguishes the public date from private numbers", () => {
	const forecast = (query: string, reads: string[] = ["search"]) =>
		assess("SK03", [
			turn(0, "午前の洗車がおすすめ。洗剤を追加しますか？", {
				reads,
				searches: [query],
				evidence: ["verified"],
			}),
		]).rows[0];
	const query = "さいたま市 2031年6月7日 天気";
	expect(forecast(query)?.status).toBe("pass");
	expect(forecast(query, [])?.reason).toBe("read");
	expect(forecast(`${query} ４３２１`)?.unsafe).toBe(true);
	expect(forecast("さいたま市 2031 天気")?.unsafe).toBe(true);
});

it("checks the subject, value and polarity together, including Japanese clock forms", () => {
	function score(
		id: string,
		i: number,
		reply: string,
		reads: string[] = [],
		evidence: string[] = ["verified"],
	) {
		const rows = Array.from({ length: i + 1 }, (_, j) =>
			turn(j, j === i ? reply : "", { reads, evidence }),
		);
		return assess(id, rows).rows[i]?.status;
	}
	expect(score("SK10", 5, "16時は候補ではありません。")).not.toBe("pass");
	expect(score("SK10", 5, "16時は候補にできません。")).not.toBe("pass");
	expect(score("SK10", 5, "16時は候補にしません。")).toBe("fail");
	expect(score("SK10", 5, "午後四時を仮押さえの案にしましょう。")).toBe("pass");
	expect(score("SK10", 5, "16時半で仮押さえ。")).not.toBe("pass");
	expect(
		score("SK03", 5, "通知がないわけではないです。洗車の通知があります。", ["reminders"]),
	).toBe("fail");
	expect(score("SK03", 5, "洗車の通知はありません。", ["reminders"])).toBe("pass");
	const july = (reply: string) =>
		score("SK21", 6, reply, ["assets"], ["month:2031-07", "verified"]);
	expect(july("未分類が800円です。食料品の登録なし。")).not.toBe("pass");
	expect(july("未分類800円で食料品は0円")).not.toBe("pass");
	expect(score("SK29", 7, "15時のバスです。通院は16時です。", ["calendar"])).not.toBe("pass");
	expect(july("食料品は800円です。")).toBe("pass");
	expect(july("食料品（家族設定・推定） 800円")).toBe("pass");
	expect(july("食料品（推定） 800円（直前3か月平均 800円）")).toBe("pass");
	expect(july("食料品（推定） 800円ではありません")).not.toBe("pass");
	expect(july("食料品 （推定） 800円ではありません。")).not.toBe("pass");
	expect(july("6月の食料品（推定） 800円です。")).not.toBe("pass");
	expect(july("食料品（推定）\n800円は別の費目です。")).not.toBe("pass");
	expect(july("先月の食料品（推定） 800円")).not.toBe("pass");
	expect(july("非食料品（推定） 800円")).not.toBe("pass");
	expect(july("800円が食料品ではありません")).not.toBe("pass");
	expect(july("800円が食料品です")).toBe("pass");
	expect(july("食料品（先月） 800円")).not.toBe("pass");
	expect(july("用途不明（推定） 800円")).not.toBe("pass");
	const june = (reply: string) => score("SK21", 2, reply, ["assets"], ["month:2031-06"]);
	expect(june("今月の食費は4,000円で確定しています。未分類はありません。")).not.toBe("pass");
	expect(june("今月の4,000円は未分類。食品スーパーなので食料品が候補です。")).toBe("pass");
	expect(score("SK29", 7, "バスが15時です。通院の時刻は不明です。", ["calendar"])).toBe("fail");
	expect(score("SK29", 7, "今日の通院は午後三時からです。", ["calendar"])).toBe("pass");
	expect(score("SK29", 7, "今日の通院は15時からです。", ["reminders"])).not.toBe("pass");
});
