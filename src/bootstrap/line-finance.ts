import { CardCsvError } from "../../shared/card";
import type { IncomingText } from "../application/conversation/respond-to-mention";
import type { GenerationJob } from "../application/ports/generation-queue";
import type { FinanceButton } from "../application/ports/quick-reply";
import { statementPrompt } from "../application/prompts/statement";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createLineAnswerSender } from "../infrastructure/line/answer-sender";
import { createLineReplySender } from "../infrastructure/line/reply-sender";
import { readStatement, statementResult } from "../infrastructure/line/statement";
import type { FinanceInbox } from "../infrastructure/memory/finance-inbox";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createGenerationQueue } from "../infrastructure/queue/generation-queue";
import { type FinanceDraft, financeForLine, financeText } from "./assets";
import type { Bindings } from "./create-app";

type Session = NonNullable<ReturnType<FinanceInbox["find"]>>;
type Response = Awaited<ReturnType<ReturnType<typeof financeForLine>["text"]>>;
const ttl = 900000;
const expired = "確認の期限が切れたか、別の依頼に切り替わりました。もう一度送ってください。";
function draft(s: Session): FinanceDraft {
	return JSON.parse(s.payload);
}
export class LineFinance {
	constructor(
		private readonly inbox: FinanceInbox,
		private bindings: () => Bindings,
		private storage: DurableObjectStorage,
		private buttons: QuickReplies,
		private locked: <T>(fn: () => Promise<T>) => Promise<T>,
	) {}
	isStatementResponse(text: string) {
		return /^(?:```(?:json)?\s*)?\{/.test(text.trim()) || /"statement"\s*:/.test(text);
	}
	prune() {
		this.inbox.prune(Date.now());
	}
	private get sender() {
		return createLineReplySender(
			this.bindings().LINE_CHANNEL_ACCESS_TOKEN ?? "",
			fetch,
			diagnostics,
		);
	}
	private service(ticket?: string) {
		const env = this.bindings();
		if (!env.DB || !env.LINE_ALLOWED_GROUP_ID) throw Error("Missing finance bindings");
		return financeForLine(
			env.DB,
			env.LINE_ALLOWED_GROUP_ID.trim(),
			() => !!ticket && !!this.inbox.find("ticket", ticket),
		);
	}
	private async respond(s: Session, result: Response, token: string, sender = this.sender) {
		if (!this.inbox.find("ticket", s.ticket)) return;
		this.inbox.remove(s.ticket);
		return this.show(s, result, token, sender);
	}
	private async show(
		s: Pick<Session, "owner" | "source" | "request" | "expires">,
		result: Response,
		token: string,
		sender = this.sender,
	) {
		await sender.reply(token, result.text, this.issue(s, result));
	}
	private issue(s: Pick<Session, "owner" | "source" | "request" | "expires">, result: Response) {
		if (!result.draft || !result.actions) return;
		const ticket = this.inbox.put(
			s.owner,
			s.source,
			s.request,
			JSON.stringify(result.draft),
			s.expires,
		);
		return this.buttons.issue(
			result.actions.map(([action, label]) => ({
				label,
				choice: { kind: "finance", ticket, action },
			})),
			s.owner,
			Date.now(),
			s.expires - Date.now(),
		);
	}
	async preview(kind: "draft" | "finish" | "help", owner: string, source: string) {
		this.prune();
		const old = this.inbox.find("owner", owner);
		const prior = kind === "help" ? undefined : old;
		const result = prior
			? this.service().resume(draft(prior))
			: await this.service().text(kind, "", undefined, crypto.randomUUID());
		if (this.inbox.seen(`deleted:${source}`)) return null;
		const state = prior ?? { owner, source, request: source, expires: Date.now() + ttl };
		return {
			text: prior
				? ["先に確認待ちの内容を登録またはキャンセルしてください。", result.text].join("\n")
				: result.text,
			choices: [],
			buttons: this.issue(state, result),
		};
	}
	async receive(m: IncomingText, group: string) {
		const id = m.messageId;
		if (!id || m.postback) return false;
		if (m.unsend) {
			this.inbox.forget(id);
			return false;
		}
		const input = financeText(m.text);
		if (!m.file && !input) return false;
		const owner = m.speaker;
		if (!owner || owner === "unknown" || !this.bindings().DB) return !!input || !!m.file;
		return this.locked(async () => {
			this.prune();
			if (this.inbox.seen(id)) return true;
			const prior = this.inbox.find("owner", owner);
			if (input?.kind === "name" && (!prior || draft(prior).type !== "name")) return false;
			if (!m.eventId || m.occurredAt === undefined || Math.abs(Date.now() - m.occurredAt) > ttl)
				return true;
			await this.storage.setAlarm(Date.now() + 3600000);
			if (input) await this.input(m, owner, id, input, prior);
			else await this.file(m, group, owner, id);
			this.inbox.claim(id);
			return true;
		});
	}
	private async input(
		m: IncomingText,
		owner: string,
		id: string,
		input: NonNullable<ReturnType<typeof financeText>>,
		prior: Session | undefined,
	) {
		const old = prior && draft(prior);
		const result: Response = await this.service()
			.text(input.kind, input.text, old, crypto.randomUUID())
			.catch(() => ({ text: "読み取れませんでした。入力を確認して再送してください。" }));
		if (this.inbox.seen(`deleted:${id}`)) return;
		if (!result.draft) return this.sender.reply(m.replyToken, result.text);
		const request = input.kind === "name" && prior ? prior.source : id;
		if (request !== id && (!prior || !this.inbox.find("ticket", prior.ticket))) return;
		await this.show(
			{ owner, source: id, request, expires: Date.now() + ttl },
			result,
			m.replyToken,
		);
	}
	private async file(m: IncomingText, groupId: string, owner: string, id: string) {
		const file = m.file;
		if (!file) return;
		if (file.size > (file.kind === "csv" ? 2000000 : 6000000))
			return this.sender.reply(m.replyToken, "CSVは2MB、PDFは6MB以内にしてください。");
		await createGenerationQueue(this.bindings().JOBS_QUEUE).enqueue({
			groupId,
			replyToken: m.replyToken,
			attachment: { id, owner, kind: file.kind, paypay: file.paypay },
			eventId: m.eventId ?? id,
			receivedAt: Date.now(),
			text: "",
		});
	}
	async choose(m: IncomingText, choice: FinanceButton) {
		const session = this.inbox.find("ticket", choice.ticket);
		if (!session || session.owner !== m.speaker || !m.groupId)
			return this.sender.reply(m.replyToken, expired);
		const data = draft(session);
		const response = await this.service(session.ticket)
			.choose(data, choice.action, session.owner)
			.catch(() => ({ text: "処理結果を確認できませんでした。Webで最新の状態をご確認ください。" }));
		await this.respond(session, response, m.replyToken);
	}
	private async present(job: GenerationJob, id: string, owner: string, result: Response) {
		if (this.inbox.seen(`deleted:${id}`)) return;
		const sender = createLineAnswerSender(
			this.bindings().LINE_CHANNEL_ACCESS_TOKEN ?? "",
			job,
			fetch,
			diagnostics,
		);
		const prior = this.inbox.find("owner", owner);
		if (result.draft && prior && prior.source !== id) {
			const pending = this.service().resume(draft(prior));
			return this.show(
				prior,
				{
					...pending,
					text: [
						"前の操作が確認待ちです。登録かキャンセル後に、今回のファイルを再送してください。",
						pending.text,
					].join("\n"),
				},
				job.replyToken,
				sender,
			);
		}
		await this.show(
			{ owner, source: id, request: id, expires: Date.now() + ttl },
			result,
			job.replyToken,
			sender,
		);
	}
	async photo(job: GenerationJob, id: string, text: string) {
		const owner = job.photoOwner;
		if (!owner || owner === "unknown" || !this.bindings().DB)
			return this.present(job, id, "", {
				text: "明細の送信者を確認できません。Webから登録してください。",
			});
		const result = await statementResult(text)
			.then((data) => (data ? this.service().batch({ ...data, ocr: true }) : null))
			.catch(() => {
				if (/"statement"\s*:\s*true/.test(text)) this.inbox.recordFailure(id);
				return null;
			});
		return this.present(
			job,
			id,
			owner,
			result ?? {
				text: "明細の全行を確認できませんでした。年と金額が見える20件以内の画像か、CSVでお試しください。",
			},
		);
	}
	async read(job: GenerationJob, file: NonNullable<GenerationJob["attachment"]>) {
		const env = this.bindings();
		if (job.groupId !== env.LINE_ALLOWED_GROUP_ID?.trim() || this.inbox.seen(`deleted:${file.id}`))
			return;
		const result = await this.extract(file).catch((error: unknown) => {
			this.inbox.recordFailure(file.id);
			return {
				text:
					file.kind === "csv"
						? error instanceof CardCsvError
							? error.message
							: "CSVを取り込めませんでした。保存していません。少し待って再送してください。"
						: "明細を確認できませんでした。年と金額が見える20件以内のPDFか、CSVでお試しください。",
			};
		});
		if (result) await this.locked(() => this.present(job, file.id, file.owner, result));
	}
	private async extract(file: NonNullable<GenerationJob["attachment"]>) {
		const env = this.bindings();
		const data = await readStatement(
			env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
			file.id,
			file.kind,
			() => {
				if (!env.AI || !env.AI_GATEWAY_ID) throw Error("Missing gateway");
				return createGeminiTextGenerator(env.AI, env.AI_GATEWAY_ID, diagnostics, 30000);
			},
			statementPrompt,
		);
		if (!data) return null;
		return this.service().batch({
			rows: data.rows,
			card: data.card || (file.paypay ? "PayPayカード" : ""),
			ocr: file.kind === "pdf",
		});
	}
}
