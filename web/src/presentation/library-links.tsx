import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
export function Jump({
	hash = "",
	view = "jobs",
	children,
}: { hash?: string; view?: "jobs" | "spaces" | "topics"; children: ReactNode }) {
	return (
		<Link
			to="/"
			search={{ view }}
			hash={hash}
			activeOptions={{ includeHash: true }}
			className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline"
		>
			{children}
			<ChevronRight aria-hidden size={16} />
		</Link>
	);
}
export function Pages({
	hash,
	more,
	view = "jobs",
}: { hash: string; more: boolean; view?: "jobs" | "spaces" | "topics" }) {
	const [path = "", raw = "1"] = hash.split(":");
	const page = Number(raw);
	if (!more && page === 1) return null;
	return (
		<nav aria-label="ページ移動" className="mt-5 flex items-center justify-center gap-6 text-sm">
			{page > 1 && (
				<Jump view={view} hash={page === 2 ? path : `${path}:${page - 1}`}>
					前へ
				</Jump>
			)}
			{page}ページ
			{more && (
				<Jump view={view} hash={`${path}:${page + 1}`}>
					次へ
				</Jump>
			)}
		</nav>
	);
}
