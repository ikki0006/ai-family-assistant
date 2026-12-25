import { useRef } from "react";
import Markdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";
import { type ReportData, ReportDownload } from "./report-download";

const components: Components = {
	h1: "h3",
	h2: "h3",
	h3: "h4",
	h4: "h5",
	h5: "h6",
	img: ({ alt }) => alt || null,
	a: ({ href, children }) =>
		href && /^https?:\/\//i.test(href) ? (
			<a href={href} target="_blank" rel="noopener noreferrer">
				{children}
			</a>
		) : (
			<>{children}</>
		),
	table: ({ children }) => (
		<div className="overflow-x-auto rounded-lg border">
			<table>{children}</table>
		</div>
	),
};

export function ReportBody({ data }: { data: ReportData }) {
	const article = useRef<HTMLElement>(null);
	return (
		<>
			<article
				ref={article}
				className="report min-w-0 text-[15px] leading-7 [overflow-wrap:anywhere]"
			>
				<Markdown remarkPlugins={[gfm]} components={components}>
					{data.markdown}
				</Markdown>
			</article>
			<ReportDownload article={article} data={data} />
		</>
	);
}
