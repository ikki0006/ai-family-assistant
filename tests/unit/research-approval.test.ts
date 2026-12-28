import { expect, it, vi } from "vitest";
import { resolveResearchChoice } from "../../src/application/jobs/approve-research";
import { proposeResearch } from "../../src/application/jobs/propose-research";
import type { ResearchApprovalStore } from "../../src/application/ports/research-approval";
import type { ResearchPlan } from "../../src/domain/jobs/research";

const update = { key: "document", version: 2, parent: "parent", space: "space" };
const row = { title: "展示", space: "旅行", update };
const steps = [{ kind: "related" as const }];
const base = { goal: "料金を修正", at: "2030-01-01T12:00:00+09:00", query: "展示", days: 1 };
const context = {
	thread: "topic",
	now: 1,
	latestText: "展示の資料の料金を直して",
	link: undefined,
	quote: undefined,
	searchAvailable: true,
};
function fixture() {
	return {
		spaces: {
			named: () => undefined,
			list: () => [],
			existing: () => ({ id: "space", title: "旅行" }),
		},
		documents: {
			quoted: () => undefined,
			search: vi.fn(() => [row]),
			target: () => ({ job: "parent", goal: "展示", revision: 2, space: "space" }),
		},
		list: () => [],
		create: vi.fn(() => "登録"),
		cancel: vi.fn(() => true),
		dismiss: vi.fn(),
		retryRevision: vi.fn(() => "再開"),
	} satisfies ResearchApprovalStore;
}

it("binds the stored parent to the button without mutating the proposed plan", () => {
	const jobs = fixture();
	const ref = Object.freeze({ key: "document", version: 2 });
	const request = { plan: { ...base, steps, update: ref }, source: "question" };
	const menu = proposeResearch(request, jobs, context);
	expect(menu.options?.[0]?.choice).toMatchObject({
		kind: "research",
		approve: true,
		filed: "space",
		request: { plan: { update } },
	});
	expect(request.plan.update).toEqual({ key: "document", version: 2 });
	expect(jobs.create).not.toHaveBeenCalled();
});

it("rejects an invalid link or ungrounded search and keeps candidate selection separate from approval", () => {
	const jobs = fixture();
	const request = { plan: { ...base, steps, revise: "展示" }, source: "question" };
	expect(proposeResearch(request, jobs, { ...context, link: null }).options).toBeUndefined();
	expect(
		proposeResearch(request, jobs, { ...context, latestText: "料金を直して" }).options,
	).toBeUndefined();
	expect(jobs.documents.search).not.toHaveBeenCalled();
	jobs.documents.search.mockReturnValueOnce([
		row,
		{ ...row, update: { ...update, key: "another" } },
	]);
	const pick = proposeResearch(request, jobs, context).options?.[0]?.choice;
	if (pick?.kind !== "revision") throw Error("expected selection");
	const menu = resolveResearchChoice(jobs, pick, "topic", 1);
	expect(menu.options?.[0]?.choice).toMatchObject({
		kind: "research",
		approve: true,
		request: { plan: { update } },
	});
	expect(jobs.create).not.toHaveBeenCalled();
});

const cases: { mode: string; plan: ResearchPlan }[] = [
	{ mode: "revision", plan: { ...base, steps, update } },
	{ mode: "restore", plan: { ...base, steps, update, restore: { source: "first", version: 1 } } },
	{ mode: "watch", plan: { ...base, update } },
];
it.each(cases)("revalidates the parent and destination before committing a $mode", ({ plan }) => {
	const jobs = fixture();
	const choice = {
		kind: "research" as const,
		approve: true,
		request: { source: "question", plan },
		filed: "space",
	};
	const resolve = () => resolveResearchChoice(jobs, choice, "topic", 1);
	jobs.documents.search.mockReturnValueOnce([]);
	expect(resolve().options).toBeUndefined();
	jobs.documents.search.mockReturnValueOnce([
		{ ...row, update: { ...update, parent: "replacement" } },
	]);
	const stale = resolve();
	if (plan.restore) expect(stale.options).toBeUndefined();
	else
		expect(stale.options?.[0]?.choice).toMatchObject({
			kind: "research",
			request: { plan: { update: { parent: "replacement" } } },
		});
	resolveResearchChoice(jobs, { ...choice, filed: "other" }, "topic", 1);
	resolveResearchChoice(jobs, { ...choice, approve: false }, "topic", 1);
	expect(jobs.create).not.toHaveBeenCalled();
	expect(jobs.retryRevision).not.toHaveBeenCalled();
	expect(resolve().text).toBe("登録");
	expect(jobs.create).toHaveBeenCalledExactlyOnceWith(
		"topic",
		"question",
		plan,
		1,
		undefined,
		"family",
	);
});
