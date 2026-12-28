import { expect, it } from "vitest";
import { type ReleaseSample, compareReleases } from "../../src/domain/proactive/release-review";
import {
	DECISION_MODEL,
	GEMINI_MODEL,
	estimatedCost,
} from "../../src/infrastructure/ai/turn-usage";

const active: ReleaseSample = {
	release: "active",
	first: 5,
	last: 6,
	comparable: 1,
	evaluated: 10,
	missed: 0,
	pending: 0,
	unknown: 0,
	confirmations: 0,
	dismissed: 0,
	calls: 10,
	priced: 0,
	nanoUsd: 0,
	unmetered: 0,
};
const previous = { ...active, release: "prior", first: 2, last: 3, missed: 1 };
it("requires enough evidence under the same conditions and avoids comparing a rollback to itself", () => {
	const compare = (current: Partial<ReleaseSample>) =>
		compareReleases("active", [
			{ ...previous, release: "older", first: 1, last: 1 },
			{ ...active, ...current },
			previous,
		]);
	expect(compare({})).toMatchObject({ status: "comparable", previous: { release: "prior" } });
	expect(compare({ first: 3 })).toMatchObject({ status: "overlap" });
	expect(compare({ comparable: 0 })).toMatchObject({ status: "changed" });
	expect(compare({ evaluated: 9 })).toMatchObject({ status: "small" });
	expect(compare({ pending: 1 })).toMatchObject({ status: "incomplete" });
	expect(compare({ unknown: 1 })).toMatchObject({ status: "incomplete" });
	expect(compareReleases("active", [active])).toMatchObject({ status: "waiting", previous: null });
});
it("prices cached inputs and thinking without inferring missing usage", () => {
	const metadata = {
		promptTokenCount: 100,
		candidatesTokenCount: 10,
		cachedContentTokenCount: 20,
		thoughtsTokenCount: 2,
	};
	expect(estimatedCost(GEMINI_MODEL, metadata)).toBe(211500);
	expect(estimatedCost(DECISION_MODEL, { promptTokenCount: 100 })).toBe(10000);
	for (const invalid of [
		undefined,
		null,
		{ promptTokenCount: 1 },
		{ ...metadata, cachedContentTokenCount: 101 },
		{ ...metadata, thoughtsTokenCount: -1 },
	]) {
		expect(estimatedCost(GEMINI_MODEL, invalid)).toBeUndefined();
	}
});
