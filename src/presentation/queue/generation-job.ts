import { z } from "zod";

const jobSchema = z.object({
	eventId: z.string().min(1).max(128),
	attachment: z
		.object({
			id: z.string().regex(/^\d{1,64}$/),
			owner: z.string().min(1),
			kind: z.enum(["csv", "pdf"]),
			paypay: z.boolean(),
		})
		.optional(),
	photoOwner: z.string().min(1).optional(),
	imageId: z
		.string()
		.regex(/^[0-9]{1,64}$/)
		.optional(),
	passive: z.boolean().optional(),
	threadScan: z.boolean().optional(),
	followupId: z.string().uuid().optional(),
	quotedMessageId: z.string().min(1).optional(),
	groupId: z.string().regex(/^C[0-9a-f]{32}$/),
	text: z.string().trim().max(2000),
	memory: z
		.object({ messageId: z.string().min(1), epoch: z.number().int().nonnegative() })
		.optional(),
	replyToken: z.string().min(1),
	receivedAt: z.number().int().nonnegative(),
});

export function parseGenerationJob(value: unknown) {
	const result = jobSchema.parse(value);
	if (!result.text && !result.memory && !result.imageId && !result.attachment)
		throw new Error("Invalid job");
	if (result.attachment && (result.imageId || result.memory || result.text))
		throw Error("Invalid job");
	const {
		photoOwner,
		attachment,
		memory,
		passive,
		threadScan,
		quotedMessageId,
		imageId,
		followupId,
		...base
	} = result;
	return {
		...base,
		...(photoOwner && imageId ? { photoOwner } : {}),
		...(attachment ? { attachment } : {}),
		...(followupId ? { followupId } : {}),
		...(imageId ? { imageId } : {}),
		...(memory ? { memory } : {}),
		...(passive ? { passive } : {}),
		...(threadScan ? { threadScan: true } : {}),
		...(quotedMessageId ? { quotedMessageId } : {}),
	};
}
