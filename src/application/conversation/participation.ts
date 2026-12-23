export function explicitReminderRequest(text: string): boolean {
	return /(?:リマインド|通知|知らせ|教え).*(?:して|てね|お願い|頼む|て$)|(?:通知|リマインド).*(?:停止|削除|再開|変更|一覧)|(?:停止|削除|再開|変更).*(?:通知|リマインド)/.test(
		text,
	);
}

export function historyCorrection(text: string) {
	return /(?:会話履歴|履歴|前のやりとり|前のやり取り)(?:に(?:ある|あります|書|載|残|出)|(?:を|から)?(?:見|確認|探|読))/u.test(
		text,
	);
}

export function refersToPrevious(text: string) {
	return /(?:(?:^|[、。！!？?，,\s])上の(?!階|方|段)|さっきの|先ほどの|直前の|今の写真|この画像|この写真)/u.test(
		text,
	);
}
