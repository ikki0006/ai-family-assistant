type Times = { morning: boolean; evening: boolean; morningAt: string; eveningAt: string };
export function nextBriefing(p: Times, now: number) {
	const day = new Date(now + 32400000).toISOString().slice(0, 10);
	const choices = (["morning", "evening"] as const)
		.filter((k) => p[k])
		.map((kind) => {
			const time = kind === "morning" ? p.morningAt : p.eveningAt;
			const at = Date.parse(`${day}T${time}:00+09:00`);
			return {
				at: at > now ? at : at + 86400000,
				label: kind === "morning" ? "朝（当日分）" : "夜（翌日分）",
			};
		})
		.filter((c) => Number.isFinite(c.at))
		.sort((a, b) => a.at - b.at);
	const next = choices[0];
	return next
		? `次回のまとめの目安（本日配信済みの枠は再送しません）　${new Date(next.at + 32400000).toISOString().slice(5, 16).replace("-", "/").replace("T", " ")}　${next.label}`
		: "朝と夜のまとめは両方オフです。ごみの案内も届きません。";
}
