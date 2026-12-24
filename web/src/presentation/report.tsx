import type { Research } from "../domain/family";

function lines(markdown: string) {
	let offset = 0;
	return markdown.split("\n").map((text) => {
		offset += text.length + 1;
		if (/^#{1,6} /.test(text))
			return (
				<h3 key={offset} className="pt-2 font-bold">
					{text.replace(/^#+ /, "")}
				</h3>
			);
		return (
			<p key={offset} className="whitespace-pre-wrap">
				{text.replace(/^[-*] /, "• ")}
			</p>
		);
	});
}

export function Report({
	report,
	first,
}: { first: boolean; report: NonNullable<Research["document"]> }) {
	const selected = first && location.hash === `#doc-${report.key}`;
	return (
		<details open={selected} className="rounded-xl bg-muted p-4 text-sm leading-relaxed">
			<summary className="cursor-pointer font-semibold">資料を開く（第{report.version}版）</summary>
			<div className="mt-3 space-y-1">{lines(report.markdown)}</div>
		</details>
	);
}
