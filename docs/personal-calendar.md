# 個人カレンダーの接続

家族LINEで本人が確定したプロフィールを、Webのログインユーザーに関連付けます。Webの右上の歯車（`/app/?view=calendar`）から設定します。家族用の共有カレンダーは任意です。個人カレンダーは専用のサービスアカウントと共有する必要がありません。

## 管理者の初期設定

既存の Cloudflare Access の Web 用 Google ログインと許可メール一覧を維持してください。Web 用の許可リストには利用する家族それぞれのログインメールが必要です。LINE と Google には下記の同一のコールバックURLを登録します。山括弧の部分を本番ホスト名に置き換え、末尾のスラッシュは付けません。

```text
https://<Webのホスト名>/app/calendar/callback
```

1. [LINE Developers](https://developers.line.biz/console/) で bot の Messaging API と**同じプロバイダー**に LINE Login チャネルを作成し、Webアプリで上のURLを登録します。同じプロバイダーでないと同じ人のユーザーIDが一致しません。開発中は利用者の権限を設定し、家族がログインできる状態にしてください。
2. [Google Cloud](https://console.cloud.google.com/auth/clients) で Calendar API を有効にしたプロジェクトを選択。Google Auth Platform で対象者とデータアクセスを設定し、Webアプリ用 OAuth クライアントを新規作成します。「承認済みのリダイレクト URI」に上のURLを登録します。Access の IdP やサービスアカウント鍵を流用しません。外部・テスト中の場合は各家族をテストユーザーに追加します。この状態のカレンダー用更新トークンは通常7日で失効します。
3. Google の要求スコープは `openid`、`email` と、`https://www.googleapis.com/auth/` 以下の `calendar.calendarlist.readonly`、`calendar.freebusy`、`calendar.events.owned.readonly`。編集権限付きの場合は最後を `calendar.events.owned` に置き換えます。
4. Cloudflare の対象 Worker → Settings → Variables and Secrets で次の値を Secret として登録します。GitHubやチャットに貼らないでください。

| Worker Secret | 取得元 |
| --- | --- |
| `LINE_LOGIN_CHANNEL_ID` | LINE Login のチャネルID |
| `LINE_LOGIN_CHANNEL_SECRET` | 同じチャネルのチャネルシークレット |
| `GOOGLE_CALENDAR_CLIENT_ID` | Google の新しい Web OAuth クライアントID |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | 同じクライアントのシークレット |
| `CALENDAR_TOKEN_KEY` | 自分の端末で次のコマンドで生成する32バイトの乱数。更新トークンの暗号化に使います |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

鍵の変更・紛失時は全員のGoogle再連携が必要です。D1 は通常の main 配備で `0012_personal_calendars.sql` を適用します。会員と連携は初期状態では空です。

## 各自の設定

1. 家族の LINE グループで bot をメンションして「プロフィール登録: 自分の呼び名」と送ります。既に本人が確定したプロフィールがあれば不要です。
2. 自分の Web ログインで歯車を開き、「LINEで本人確認」。LINE Login で今回の送信者と同じアカウントを使用します。10分以内に同じブラウザーで完了してください。
3. 「Googleと連携」で読み取り、または「編集権限つきで連携」で作成・更新を許可します。Google の同意画面で必要な権限をすべて許可します。自分が所有するカレンダーが表示されます。Googleアカウントは複数追加できます。同一Googleアカウントを複数人には関連付けられません。
4. 一覧でカレンダーごとに利用範囲を選択します。同じGoogleアカウントの再連携で一覧を取り直し、共有設定はリセットされます。

| 選択 | 本人のWeb | 家族LINEと回答生成用モデル |
| --- | --- | --- |
| 使わない（初期値） | カレンダー名のみ | 取得しない |
| 自分のWebだけ | 予定を表示 | 取得しない |
| 時間帯だけ共有 | 予定を表示 | FreeBusy の時間帯のみ |
| 予定名と時間を共有 | 予定を表示 | 時間と予定名。非公開の予定名は伏せる |

Web は開始日から7日間、最大20件、日本時間で表示します。参加者がいない時間指定の通常の単発予定を追加・変更できます。更新は保存直前の版と Google の If-Match を照合します。終日・定期・招待のある予定の変更や削除は Google で行ってください。Google 自体の共有ルールにも注意してください。

LINE は共有対象をまとめて照会します。質問者本人にも非共有データは返しません。家族の質問に関係する情報として、対象期間中の共有予定が AI Gateway 経由で Gemini に渡ります。全員の空きを保証しません。個人カレンダーは最大10件を同時に照会し、超過・一部失敗は不完全な結果として扱います。MCP に個人予定は公開しません。

## 解除と既存の家族用カレンダー

WebでGoogleアカウントを解除すると該当の更新トークンと設定をDBから削除します。LINE連携の解除や、元のLINEプロフィール削除でも関連する全設定を削除します。Google上の予定と以前のLINE配信は残ります。Google側の許可は必要に応じて[接続管理](https://myaccount.google.com/connections)でも解除します。

従来のサービスアカウント設定がある間はそのカレンダーを家族向けに独立して参照し、同じIDは新規の個人選択から除外します。停止するには Worker の `GOOGLE_FAMILY_CALENDAR_ID` と `GOOGLE_SERVICE_ACCOUNT_JSON` を取り除き、必要に応じてGoogle側の共有と鍵も解除します。以降は個人設定で共有したカレンダーだけを使います。
