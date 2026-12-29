import { z } from "zod";

const ref = z.uuid();
export const calendarAction = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("link"), ref: z.string().regex(/^[a-f0-9]{64}$/) }),
	z.strictObject({
		type: z.literal("issueCode"),
		name: z
			.string()
			.trim()
			.min(1)
			.max(20)
			.regex(/^[^\r\n]+$/),
	}),
	z.strictObject({ type: z.literal("begin") }),
	z.strictObject({
		type: z.literal("share"),
		ref,
		sharing: z.enum(["off", "busy", "details"]),
		editors: z.enum(["none", "owner", "family"]),
		version: z.int().positive(),
	}),
	z.strictObject({ type: z.literal("check"), ref }),
	z.strictObject({ type: z.literal("remove"), ref }),
	z.strictObject({ type: z.literal("unlink") }),
]);
export type CalendarAction = z.output<typeof calendarAction>;
