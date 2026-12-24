import type { QuickReply } from "../../application/ports/quick-reply";
function postback({ label, data, displayText }: QuickReply) {
	return { type: "postback", label, data, displayText };
}

function improvementCard(text: string, choices: QuickReply[]) {
	return {
		type: "flex",
		altText: "改修内容の確認です。トーク内のカードで承認またはキャンセルを選んでください。",
		contents: {
			type: "bubble",
			body: {
				type: "box",
				layout: "vertical",
				spacing: "md",
				contents: [
					{ type: "text", text, wrap: true, size: "sm" },
					{
						type: "text",
						text: "有効期限は発行から24時間です。",
						size: "xs",
						color: "#606975",
						wrap: true,
					},
				],
			},
			footer: {
				type: "box",
				layout: "vertical",
				spacing: "sm",
				contents: choices.map((button, index) => ({
					type: "button",
					height: "sm",
					style: index === 0 ? "primary" : "secondary",
					action: postback(button),
				})),
			},
		},
	};
}
export function textMessage(text: string, choices?: QuickReply[]) {
	if (
		choices &&
		(choices.length > 13 ||
			choices.some(
				(c) => !c.label || c.label.length > 20 || c.data.length > 300 || c.displayText.length > 300,
			))
	)
		throw new Error("Invalid quick reply");
	if (choices?.length === 2 && choices.every((c) => c.presentation === "improvement"))
		return improvementCard(text, choices);
	return {
		type: "text",
		text,
		...(choices?.length
			? {
					quickReply: {
						items: choices.map((c) => ({ type: "action", action: postback(c) })),
					},
				}
			: {}),
	};
}
