type BankStage = "login" | "homepage" | "unavailable";
export type BrowserResult =
	| { type: "banks"; paypay: BankStage; resona: BankStage }
	| { type: "demo"; url: string };
export type BrowserCheck = (
	mode: BrowserResult["type"],
) => Promise<BrowserResult | { type: "limited" } | { type: "failed" }>;
