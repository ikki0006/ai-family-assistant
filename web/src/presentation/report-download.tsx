import { Download } from "lucide-react";
import type { RefObject } from "react";
import { Button } from "./ui/button";

export interface ReportData {
	goal: string;
	version: number | null;
	checked: number | null;
	markdown: string;
}

function save(name: string, type: string, text: string) {
	const link = document.createElement("a");
	const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
	link.href = url;
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function standalone(article: HTMLElement, goal: string) {
	const heading = document.createElement("h1");
	heading.textContent = goal;
	return `<!doctype html><html lang="ja"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>調査資料</title>
<style>
body{max-width:48rem;margin:auto;padding:1rem;font:1rem/1.8 system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:1.4rem}h3{border-left:.25rem solid;padding-left:.6rem}p{white-space:pre-line}
div,pre{overflow:auto}table{border-collapse:collapse}th,td{padding:.5rem;border:1px solid;min-width:6em}
</style><body>${heading.outerHTML}${article.outerHTML}</body></html>`;
}

function tableData(article: HTMLElement) {
	return Array.from(article.querySelectorAll("table"), (table) =>
		Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent ?? "")),
	);
}

const formats = ["HTML", "Markdown", "JSON"] as const;

function download(article: HTMLElement, data: ReportData, format: (typeof formats)[number]) {
	const name = data.version === null ? "調査結果" : `調査資料-第${data.version}版`;
	if (format === "HTML") return save(`${name}.html`, "text/html", standalone(article, data.goal));
	if (format === "Markdown") return save(`${name}.md`, "text/markdown", data.markdown);
	const tables = tableData(article);
	return save(`${name}.json`, "application/json", JSON.stringify({ ...data, tables }, null, 2));
}

export function ReportDownload({
	article,
	data,
}: { article: RefObject<HTMLElement | null>; data: ReportData }) {
	return (
		<details className="mt-4 border-t pt-3">
			<summary className="cursor-pointer text-sm font-semibold text-primary">
				<Download size={16} className="mr-1 inline" />
				資料を保存
			</summary>
			<p className="my-2 text-xs leading-relaxed text-muted-foreground">
				閲覧用のHTML、編集用のMarkdown、本文と表を含むJSONから選べます。
			</p>
			<div className="flex flex-wrap gap-2">
				{formats.map((format) => (
					<Button
						key={format}
						variant="outline"
						onClick={() => {
							if (article.current) download(article.current, data, format);
						}}
					>
						{format}
					</Button>
				))}
			</div>
		</details>
	);
}
