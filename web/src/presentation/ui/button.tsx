import { type VariantProps, cva } from "class-variance-authority";
import { clsx } from "clsx";
import type { ComponentProps } from "react";
import { twMerge } from "tailwind-merge";

// shadcn/ui button, limited to the variants used by the family portal.
const variants = cva(
	"inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold text-sm transition-colors disabled:opacity-60",
	{
		variants: {
			variant: {
				default: "bg-primary text-primary-foreground hover:opacity-90",
				ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground",
				outline: "border bg-card text-foreground hover:bg-secondary",
			},
			size: { default: "min-h-11 px-4", icon: "size-11" },
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);
export function Button({
	className,
	variant,
	size,
	...props
}: ComponentProps<"button"> & VariantProps<typeof variants>) {
	return (
		<button
			type="button"
			data-slot="button"
			className={twMerge(clsx(variants({ variant, size }), className))}
			{...props}
		/>
	);
}
