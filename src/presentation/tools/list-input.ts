import { z } from "zod";
export const collection = z.strictObject({
	op: z.enum(["show", "create", "rename", "delete", "add", "edit", "remove"]),
	listId: z.string().min(1).max(256).optional(),
	itemId: z.string().min(1).max(256).optional(),
	name: z.string().trim().min(1).max(40).optional(),
	text: z.string().trim().min(1).max(100).optional(),
	note: z.string().max(300).optional(),
	page: z.number().int().min(1).max(20).optional(),
});
