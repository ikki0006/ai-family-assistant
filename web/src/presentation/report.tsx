import type { Research } from "../domain/family";
import { ReportBody } from "./report-body";

export function Report({
	report,
	first,
	goal,
	checked,
}: {
	goal: string;
	checked: number | null;
	first: boolean;
	report: NonNullable<Research["document"]>;
}) {
	const selected = first && location.hash === `#doc-${report.key}`;
	return (
		<details open={selected} className="text-sm">
			<summary className="cursor-pointer rounded-xl bg-muted px-4 py-3 font-semibold">
				資料を開く（第{report.version}版）
			</summary>
			<div className="mt-4">
				<ReportBody data={{ goal, checked, version: report.version, markdown: report.markdown }} />
			</div>
		</details>
	);
}
