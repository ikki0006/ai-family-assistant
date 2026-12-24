export function explicitReminderRequest(text: string): boolean {
	return /(?:リマインド|通知|知らせ|教え).*(?:して|てね|お願い|頼む|て$)|(?:通知|リマインド).*(?:停止|削除|再開|変更|一覧)|(?:停止|削除|再開|変更).*(?:通知|リマインド)/.test(
		text,
	);
}
