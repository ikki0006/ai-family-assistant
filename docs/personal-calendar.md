# 個人カレンダーの接続

Webの右上の歯車から家族LINEのプロフィールを自分のWebアカウントに登録します。予定の閲覧・編集にはマイカレンダー（`/app/?view=calendar`）を開きます。家族用の共有カレンダーは任意です。個人カレンダーは専用のサービスアカウントと共有する必要がありません。

## 管理者の初期設定

既存の Cloudflare Access の Web 用 Google ログインと許可メール一覧を維持してください。Web 用の許可リストには利用する家族それぞれのログインメールが必要です。Google カレンダー用 OAuth クライアントに下記のコールバックURLを登録します。山括弧の部分を本番ホスト名に置き換え、末尾のスラッシュは付けません。

```text
https://<Webのホスト名>/app/calendar/callback
```

1. [Google Cloud](https://console.cloud.google.com/auth/clients) で Calendar API を有効にしたプロジェクトを選択。Google Auth Platform で対象者とデータアクセスを設定し、Webアプリ用 OAuth クライアントを新規作成します。「承認済みのリダイレクト URI」に上のURLを登録します。Access の IdP やサービスアカウント鍵を流用しません。外部・テスト中の場合は各家族をテストユーザーに追加します。この状態のカレンダー用更新トークンは通常7日で失効します。
2. Google の要求スコープは `openid`、`email` と、`https://www.googleapis.com/auth/` 以下の `calendar.calendarlist.readonly`、`calendar.freebusy`、`calendar.events.owned.readonly`。編集権限付きの場合は最後を `calendar.events.owned` に置き換えます。
3. Cloudflare の対象 Worker → Settings → Variables and Secrets で次の値を Secret として登録します。GitHubやチャットに貼らないでください。

| Worker Secret | 取得元 |
| --- | --- |
| `GOOGLE_CALENDAR_CLIENT_ID` | Google の新しい Web OAuth クライアントID |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | 同じクライアントのシークレット |
| `CALENDAR_TOKEN_KEY` | 自分の端末で次のコマンドで生成する32バイトの乱数。更新トークンの暗号化に使います |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

鍵の変更・紛失時は全員のGoogle再連携が必要です。通常の main 配備で D1 の `0013_family_link_codes.sql` まで適用します。既存のプロフィール・登録済み家族・Google接続・共有設定は維持します。

## LINE Login からの移行と設定の整理

新しい設定画面が本番に出て、プロフィールの選択とGoogle連携を確認してから整理します。

| 場所 | 削除できるもの | 残すもの |
| --- | --- | --- |
| Worker → Runtime variables and secrets → Production | `LINE_LOGIN_CHANNEL_ID`、`LINE_LOGIN_CHANNEL_SECRET` | `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_ALLOWED_GROUP_ID`、上のGoogle関連3件、Access設定 |
| Worker → Builds | 残っている場合は上のLINE Login 2件、Messaging APIのキー2件、Google関連3件のビルド用コピー。旧 `NODE_VERSION`、`PNPM_VERSION` の手動指定も不要 | `SKIP_DEPENDENCY_INSTALL=1` と配備用の認証設定 |
| LINE Developers | この機能専用のLINE Loginチャネルのカレンダー用コールバックURL。他で使わないチャネル自体の削除は任意 | Messaging APIチャネル、Webhook、公式アカウント、プロバイダー |
| Google Cloud | 今回の移行で削除するものはありません | Calendar API、OAuthクライアントとリダイレクトURI、スコープ、テストユーザー、Access用の認証設定 |

旧家族カレンダー用のサービスアカウントの扱いは末尾を参照してください。GitHub Secrets・TerraformのAccess設定の変更は不要です。

## 各自の設定

1. 自分のWebログインで歯車を開き、「家族のプロフィール」で自分の名前を選びます。登録済みなら「自分として登録」、確認待ちだけなら「呼び名を確定して登録」を押し、表示された呼び名を確認します。すでに自分の登録がある人はそのまま利用できます。
2. 名前がない、または同名の場合は、呼び名を入力して「連携コードを発行」を押します。10分以内に表示された `連携 123456` 形式のメッセージを家族LINEに送信します。メンションは不要です。Webで「コード一致」の名前を確認して登録します。コードの再発行で前のコードは無効になります。送信時に既存の呼び名は上書きしません。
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

## Google連携に失敗したとき

Googleからマイカレンダーに戻ったときに、失敗した段階と確認事項が表示されます。以前のエラー画面を更新しても原因は復元できません。連携ボタンからやり直してください。

- 同意の拒否・権限不足の場合は、利用するGoogleアカウントと同意画面の選択項目を確認します。
- 認証開始時の情報や認証コードのエラーの場合は、同じブラウザーの1つのタブで10分以内に連携します。
- OAuthクライアントの認証エラー、暗号化エラー、API無効の場合は、上の初期設定で該当する項目を確認します。既存の暗号化キーは再生成しないでください。
- 問い合わせには画面のメッセージだけを使います。認証URL、Cookie、シークレットは共有しないでください。

## 登録を間違えたとき

「連携を解除」で自分の登録を解除してから選び直します。他人の連携は解除できません。呼び名を変更したい場合は家族LINEでくろひつじをメンションして「プロフィール登録: 呼び名」を送ります。

## 解除と既存の家族用カレンダー

WebでGoogleアカウントを解除すると該当の更新トークンと設定をDBから削除します。LINE連携の解除や、元のLINEプロフィール削除でも関連する全設定を削除します。Google上の予定と以前のLINE配信は残ります。Google側の許可は必要に応じて[接続管理](https://myaccount.google.com/connections)でも解除します。

従来のサービスアカウント設定がある間はそのカレンダーを家族向けに独立して参照し、同じIDは新規の個人選択から除外します。停止するには Worker の `GOOGLE_FAMILY_CALENDAR_ID` と `GOOGLE_SERVICE_ACCOUNT_JSON` を取り除き、必要に応じてGoogle側の共有と鍵も解除します。以降は個人設定で共有したカレンダーだけを使います。
