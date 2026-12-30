import type { MemoryReference } from "../conversation/conversation";
export interface GenerationJob {
	eventId: string;
	imageId?: string;
	attachment?: { id: string; owner: string; kind: "csv" | "pdf"; paypay: boolean };
	photoOwner?: string;
	passive?: boolean;
	threadScan?: boolean;
	followupId?: string;
	quotedMessageId?: string;
	memory?: MemoryReference;
	groupId: string;
	text: string;
	replyToken: string;
	receivedAt: number;
}

export function generationInWindow(receivedAt: number, now: number) {
	return now - receivedAt <= 10 * 60_000 && receivedAt <= now + 60_000;
}

export interface GenerationQueue {
	enqueue(job: GenerationJob): Promise<void>;
}
