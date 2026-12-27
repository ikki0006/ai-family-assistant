const notices: Record<string, string> = {
	"#linked": "Googleとの連携が完了しました。カレンダーごとに利用範囲を選んでください。",
	"#failed-session":
		"連携の有効期限が切れたか、開始時の情報を確認できません。同じブラウザーで連携をやり直し、10分以内に完了してください。",
	"#failed-denied":
		"Googleでアクセスが許可されませんでした。連携する場合は、利用できるアカウントで同意画面に進んでください。",
	"#failed-client":
		"GoogleがOAuthクライアントを認証できませんでした。WorkerのクライアントIDとシークレットが同じWeb用クライアントのものか確認してください。",
	"#failed-grant":
		"Googleが認証コードを受け付けませんでした。ブラウザーの戻るボタンを使わず、下の連携ボタンからやり直してください。",
	"#failed-token":
		"Googleとの認証情報の交換に失敗しました。少し待ってから連携をやり直してください。",
	"#failed-refresh":
		"Googleから更新トークンを取得できませんでした。連携をやり直し、Googleの同意画面でアクセスを許可してください。",
	"#failed-scope":
		"カレンダーの権限が足りません。もう一度連携し、Googleの同意画面で要求されたカレンダーの項目をすべて選んでください。",
	"#failed-identity":
		"Googleアカウントの情報を確認できませんでした。メールアドレスの確認が済んだアカウントでやり直してください。",
	"#failed-key":
		"認証情報を暗号化できませんでした。WorkerのCALENDAR_TOKEN_KEYが32バイトの乱数をBase64URL形式にした値か確認してください。既存の鍵は変更しないでください。",
	"#failed-api-disabled":
		"Google Calendar APIが無効です。Google CloudでOAuthクライアントと同じプロジェクトを選び、APIを有効にしてから数分後に再試行してください。",
	"#failed-calendar-list":
		"カレンダー一覧を取得できませんでした。自分が所有するカレンダーがあるか確認し、少し待ってから再試行してください。",
	"#failed-save":
		"Googleとの連携情報を保存できませんでした。このGoogleアカウントを別の家族に登録していないか確認してください。",
};

export function calendarNotice(hash: string) {
	if (Object.hasOwn(notices, hash)) return notices[hash] ?? "";
	return hash.startsWith("#failed")
		? "Googleとの連携に失敗しました。少し待ってから連携をやり直してください。"
		: "";
}
