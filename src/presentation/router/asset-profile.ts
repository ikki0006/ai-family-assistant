import { z } from "zod";
import { categories, liquidity, plans } from "../../domain/assets/value";
export const label = {
	category: z.enum(categories),
	plan: z.enum(plans),
	liquid: z.enum(liquidity),
};
export const name = z
	.string()
	.trim()
	.max(80)
	.refine((x) => !/[\r\n]/.test(x));
export const profile = z.strictObject({
	...label,
	bank: name,
	holder: name,
	included: z.boolean(),
});
