# 初回設定・配備・運用

開発の起動手順は[README](../README.md)。設定の正本は[infra](../infra/)と[wrangler.jsonc](../wrangler.jsonc)。

## 管理範囲

| 対象 | 管理元 |
| --- | --- |
| Workerリソース、D1、Queue/DLQ、consumer、5分Cron、AI Gateway | Terraform |
| コード、bindings、DOクラスとmigration | Wrangler（通常はWorkers Builds） |
| D1テーブル | `migrations/`をWranglerで適用 |
| LINE等の実行時Secret | Workers Secrets |
| Googleキー | AI GatewayのStored Keys |
| GitHub接続・Build設定 | Workers Buildsの接続画面 |
| 家族固有の収集設定 | D1。GitやTerraformへ保存しない |

Queue consumerとCronをWranglerへ重複定義しない。TerraformはコードとSecretを管理しない。

## Terraformの手動実行（GitHub Actions）

既存の本番環境が対象。Actions → Terraform → Run workflow で `main` を選び、`operation` を指定する。push、PR、Workers Buildsでは起動しない。

- `plan`（初期値）はR2の本番stateと照合し、Summaryの先頭に `Plan: 1 to add, 1 to change, 0 to destroy.` の形式で件数を表示する。置き換えは追加と削除に各1件を数える。作成・削除は対象名だけ、更新は変更属性名を示す。OAuthの許可URLは件数が同じでも内容の変更を示す。Outputsの変更は別枠に表示する。値、state、planファイルはログやArtifactに出さない。
- `apply` はその実行内で新しくplanを作り、差分があれば続けて適用する。追加の承認画面はない。先に `plan` を実行し、コミットと差分を確認してから選ぶ。外部の変更があれば前回のplanと結果が変わり得る。

Settings → Secrets and variables → Actions のRepository secretsを使用する。

| 名前 | 内容 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | R2と管理対象のCloudflareアカウントID |
| `CLOUDFLARE_API_TOKEN` | 下記のTerraform用権限とWorkers R2 Storage Editを持つUser API Token |
| `TF_ACCESS_COMMON` | 共通のGoogle IdPとZero Trustチーム名。例 `{"google_idp_id":"00000000-0000-0000-0000-000000000000","team":"example"}` |
| `TF_MCP_ACCESS` | MCPを管理する場合の本人とChatGPTの実際のコールバック。例 `{"email":"owner@example.test","redirect_uri":"https://chatgpt.com/connector/oauth/example"}` |
| `TF_WEB_ACCESS` | [家族用Web](web.md)を管理する場合の許可リスト。例 `{"emails":["owner@example.test","other@example.test"]}` |

### Access設定の移行と同期

1. 既存のGoogle IdPのUUIDとチーム名（`example.cloudflareaccess.com` なら `example`）で共通設定を登録する。トークンにはAccessアプリ・ポリシーとWorkers Scriptsの編集権限が必要。
2. MCPの旧 `TF_BALANCE_ACCESS` は `TF_MCP_ACCESS` が空の間だけ使われる。旧設定の `email` と `redirect_uri` を新設定に移し、Web用には `emails` を設定する。旧形式の `google_idp_id` が残っていれば共通値との一致を確認する。共通設定なしの旧形式では従来どおり自動同期しない。
3. mainからplanし、対象と意図しない削除がないことを確認してapplyする。成功後に旧Secretを削除する。古い値を残すと新設定を外したときに再利用される。
4. 共通設定があればActionsのapplyは差分ゼロでも対象アプリのWorker Secretsを一括更新する。MCPは `MCP_ACCESS_TEAM`、`MCP_ACCESS_AUD`、`MCP_ACCESS_EMAIL`、Webは `WEB_ACCESS_TEAM`、`WEB_ACCESS_AUD`、`WEB_ACCESS_EMAILS`。AUDはアプリ別のTerraform出力を使う。Workerの新バージョンが作られるためコード公開と重ねない。同期に失敗した場合、適用済みのインフラ変更は残る。権限とWorkerの公開状況を確認してapplyを再実行する。

ローカルTerraformはWorker Secretsを同期しない。既存の `balance_access` と `web_access` にはそれぞれ共通の `google_idp_id` も含め、Actionsと同じ値を維持する。管理中の設定を外すとアプリが削除対象になる。

R2用の鍵は実行時に生成する。本番stateにWorkerとD1がない場合や、管理中のAccess設定がSecretにない場合は停止する。GitHub上の実行は直列化し、ローカルとの競合にはR2のロックを使う。過去の実行を再利用せず、mainの最新コミットから起動する。失敗時は下記のローカル手順で詳細を確認する。

## 認証・ローカル設定

`infra/terraform.tfvars.example`からGit管理外の`infra/terraform.tfvars`を作る。
公開サブドメイン設定は`infra/production.auto.tfvars`で管理する。別環境へ複製する場合はこの設定も見直す。

Git管理外の`.env.cloudflare`に`CLOUDFLARE_API_TOKEN`と`CLOUDFLARE_ACCOUNT_ID`を保存する。Terraformの`account_id`はtfvarsにも必要。

Terraform用トークンは対象アカウントのWorker作成・管理、D1・Queues作成/編集、AI Gateway編集を許可するものを使う。workers.devのみならZone操作は不要。権限のUI名はCloudflareの[Workers認可](https://developers.cloudflare.com/workers/authorization/workers/)を参照する。管理トークンをWorker Secretや改善用Actionsへ渡さない。
### TerraformのR2バックエンド

本番stateは非公開R2バケット `ai-family-assistant-tfstate` の `production/terraform.tfstate`。バケットはこのTerraformルートの管理対象外。公開URLや自動削除ルールを設定しない。TerraformのS3ロックを有効にしている。[Cloudflareの構成例](https://developers.cloudflare.com/terraform/versioning-with-git/store-state-remotely/)

既存のUser API Tokenに対象アカウントの Workers R2 Storage Edit が必要。この権限はアカウント内の全バケットの管理・削除も許す。[R2の認証仕様](https://developers.cloudflare.com/r2/api/tokens/)に従い、次の関数でS3互換の鍵をTerraformの実行時だけ設定する。鍵、state、planはGitやログに残さない。

リポジトリ直下で次の関数を定義する。新しいシェルでは再定義する。

```sh
family_terraform() (
umask 077
set +x
set -e
set -a
source .env.cloudflare
set +a
# トークンIDはアカウントIDとは異なる。
AWS_ACCESS_KEY_ID=$(node -e '
  fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
    headers: { Authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN },
    redirect: "error", signal: AbortSignal.timeout(10000)
  }).then(async response => {
    const { result } = await response.json();
    if (!response.ok || result?.status !== "active" || !result.id) process.exit(1);
    process.stdout.write(result.id);
  })')
AWS_SECRET_ACCESS_KEY=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.env.CLOUDFLARE_API_TOKEN).digest("hex"))')
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
unset AWS_SESSION_TOKEN AWS_PROFILE
if [ "$1" = init ]; then
  shift
  terraform -chdir=infra init -backend-config="endpoints={s3=\"https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com\"}" "$@"
else
  terraform -chdir=infra "$@"
fi
)
```

新しい端末での確認手順。stateが空、意図しないコピー確認、既存リソースの再作成が出た場合は中断し、アカウントと保存先を確認する。

```sh
family_terraform init
family_terraform state list
pnpm infra:fmt
pnpm infra:validate
family_terraform plan
```

ローカルからの移行は完了済み。移行元の控えは移行した端末の `infra/pre-r2-backup/` にある。旧planは再利用せず、必ずR2のstateから新規に作成する。

## 初回構築の順序

新規環境ではconsumer・Cronより先に、`queue()`と`scheduled()`を持つアプリを配備する必要がある。
初回だけ基盤を選択して作り、最後に全体のplan/applyを行う。

```sh
family_terraform plan \
  -target=cloudflare_worker.bot \
  -target=cloudflare_d1_database.family \
  -target=cloudflare_queue.jobs \
  -target=cloudflare_queue.dead_letter \
  -target=cloudflare_ai_gateway.family \
  -out=bootstrap.tfplan
family_terraform apply bootstrap.tfplan
```

1. 作成されたDB ID、Worker/Queue名、Gateway IDを`wrangler.jsonc`と揃える。
2. `pnpm exec wrangler d1 migrations apply DB --remote`で未適用migrationを適用する。
3. Google AI Studioの課金プロジェクトのキーをGatewayのStored Keysへ、provider `google-ai-studio`・alias `default`で登録する。[AI運用](ai.md)を参照。
4. `pnpm verify`→`pnpm run deploy`で初回コードを配備する。DOはWranglerのmigrationで作るため手動作成しない。
5. 以下の全体plan/applyでconsumer・DLQ接続・Cronを反映する。
6. Workers SecretsとLINEを設定し、Workers BuildsへGitを接続する。

```sh
family_terraform plan -out=deploy.tfplan
family_terraform apply deploy.tfplan
```

既存環境で通常の変更を反映する際は、全体planを使う。初回用targetを常用しない。

## LINEとSecrets

```sh
pnpm exec wrangler secret put LINE_CHANNEL_SECRET
pnpm exec wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
# グループID取得後
pnpm exec wrangler secret put LINE_ALLOWED_GROUP_ID
# 検索を使う場合
pnpm exec wrangler secret put TAVILY_API_KEY
```

秘密値は対話入力で登録する。自己改善の`GH_IMPROVEMENT_TOKEN`とGitHub側の設定は[自己改善](improvements.md)に記載する。

1. LINE公式アカウントのMessaging APIとグループ参加を有効化する。
2. Webhook URLを`https://<worker>.<subdomain>.workers.dev/webhooks/line`に設定する。
3. Webhook検証と利用を有効にし、定型の応答メッセージを無効にする。
4. 家族グループへbotを招待し、メンション候補からbotを選んで`@bot グループID`を送る。未設定時は返信しない。
5. Observability → Logsの`group_setup_required`にある`groupId`を`LINE_ALLOWED_GROUP_ID`へ登録する。
6. 同じグループで`@bot ping`→`pong`を確認し、通常の質問を試す。

文字列だけの@botや他人・全員宛てメンションはbot宛てと扱わない。グループIDは自動登録せず、取得コマンドでのみログに出す。設定後は許可グループの全メンバーが利用でき、1対1・別グループ・roomは対象外。`LINE_ALLOWED_USER_ID`や`FUGU_API_KEY`は現行アプリでは使わない。

## Workers Builds

WorkerのConnect to Gitから対象リポジトリを接続する。GitHub Appは対象リポジトリのみ許可する。アプリ配備にGitHub Actionsは使わない。

| 設定 | 値 |
| --- | --- |
| Production branch | `main` |
| Root directory | リポジトリルート |
| Build command | `pnpm install --frozen-lockfile && pnpm verify:app` |
| Deploy command | `pnpm run deploy` |
| 非本番ブランチの自動ビルド | 無効 |
| Build variable `NODE_VERSION` | 未設定（[.node-version](../.node-version) を使用） |
| Build variable `PNPM_VERSION` | 未設定（[package.json](../package.json) の `packageManager` を使用） |
| Build variable `SKIP_DEPENDENCY_INSTALL` | `1` |

[Workers Buildsのバージョン指定](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)とGitHub Actionsで同じファイルを参照する。
旧環境で `NODE_VERSION` と `PNPM_VERSION` を固定している場合は、更新のマージ前にBuild変数から両方を削除する。次のビルドログで選ばれたバージョンを確認する。

Build用の認証トークンと実行時Secretは別管理。`.env.cloudflare`はアップロードしない。
Terraform applyは自動実行しない。D1の更新は下記のDeploy commandで行う。push後はBuild履歴と`/health`を確認する。現在Git連携設定をTerraformで管理する実装はない。

## DB更新・旧版からの移行

### mainの自動配備

Workers Builds の配備用トークンには、既存のWorker配備権限に加えて対象アカウントの D1 Edit が必要。初回のマージ前に権限と未適用のSQLを確認する。Worker実行時のSecretやGitHub Secretsにトークンを追加する必要はない。

1. Build command が `pnpm verify:app` で検証し、`dist/index.js` を生成する。ここでは本番D1を更新しない。
2. Deploy command の `pnpm run deploy` が Workers Builds の `WORKERS_CI_BRANCH=main` を確認し、`wrangler d1 migrations apply DB --remote` を実行する。Wranglerが未適用のSQLをすべて順番に適用する。未適用が0件でも次へ進む。
3. 成功した場合だけ `wrangler deploy --no-bundle dist/index.js` でWorkerを公開する。

DB更新に失敗したら公開は止まる。Buildログでエラーと適用済み範囲を確認し、原因を直して再配備する。先に成功したSQLは残り、Workerの公開失敗やロールバックでもDBは元に戻らない。稼働中の旧Workerでも動作する変更を先に適用し、不要な列の削除などは旧コードが使わなくなった後の別の配備に分ける。

### 手動更新

ローカルでの `pnpm run deploy` は従来どおりWorkerだけを配備する。手動配備で未適用分がある場合は、先に以下を実行する。自動配備中に同じDBを手動で更新しない。

```sh
pnpm exec wrangler d1 migrations list DB --remote
pnpm exec wrangler d1 migrations apply DB --remote
```

適用前に変更内容と稼働中のコードとの互換性を確認する。全未適用migrationが対象になる。
`0006_calendar_reminders.sql`以前の旧コードは列指定なしINSERTを使うため、移行時は旧9列を明示した互換版Worker→0006→新Workerの順に配備する。この移行は既存本番で実施済み。新規DBでは全migrationを適用してから最新アプリを配備する。
既存行・送信台帳は0006で保持する。新しい周期を含むDBへ旧Workerを戻さない。

## 回答とQueueの運用

通常の生成ではQueue保存後にWebhookへ200を返す。同期コマンドや改善確認は別経路で応答する。
受信後45秒未満ならReply、以降はPush。Replyの明確な400拒否もPushへ切り替えるが、通信失敗・500では二重送信を避けるため切り替えない。PushはLINEの通数枠を使う。

通常のテキスト会話は家族DOで原文と世代を確認してからD1でイベントIDを確保する。接続や原文取得に失敗しても、未確保と確認できた場合は新しい接続で1回再試行する。受信後10分を過ぎた依頼や送信取消済みの依頼は処理しない。画像と会話参照のない従来の生成は対象外。

ログの `generation_before_claim_retry` は再試行の開始、`generation_after_claim_failed` は初回呼び出しの失敗時に確保済みだったことを示す。確保後の失敗では操作やLINE送信が済んでいる可能性がある。D1の確保記録を削除しない。予定やリストの反映状況を確認した上で、必要なら新しいメンションで依頼する。

Queueはbatch 1・同時consumer 2・`max_retries=0`。ハンドラは失敗時にretryを要求するが、Queueの設定に従いDLQへ送られる。通知は次のCron、記憶整理はリース切れ後のCronでも回収する。
Queue/DLQには本文を含めず、会話参照・グループID・reply tokenなどを保持する。必要に応じてDLQを確認・破棄する。

運用上のエラーは[トラブルシュート](troubleshooting.md)、費用は[AI運用](ai.md)、配備記録は[残タスク](remaining-tasks.md)から参照する。

## お願いの実行結果と資料の移行（ADR-0044）

家族DOのSQLiteにテーブル、ビュー、トリガーを追加する。D1マイグレーションや追加のSecretsは不要。既存の5分Cronで家族ごとに最大25ジョブずつ移行する。旧資料は未分類で移行し、LINEで保存を承認するまでは話題の期限や削除に連動する。過去の定期調査では最終結果の確認時刻と最後に成功した実行の時刻が一致する場合だけ、その実行に本文を割り当てる。

- Workersのログで `report_migration` を確認する。`checked` は今回走査したジョブ数、`mismatches` は照合に失敗した件数、`done` は移行完了を示す。本文やIDは出力しない。完了後の巡回では移行ログを出さない。
- 不一致があればカーソルを進めず、旧資料を参照し、次回に同じ範囲を検査する。例外は `report_migration_failed` として記録する。予約済みの調査は継続する。異常が続く場合は旧データを保持し、移行処理を修正する。
- 再実行ではその時点に存在する元データのみを読み、削除済みの行を再作成しない。既存リンクで最新版を開けることと、旧版の表示を確認する。
- 保存済み資料がある場合は明示削除の伝播を維持できるWorkerに限って切り戻す。対応前の版しかなければ現行版を修正する。追加したSQLiteのトリガーは残るので、書き込み時のトリガー障害には別途修正が必要。旧形式への書き込みと削除連動を維持し、テーブル削除や古いバックアップの復元は行わない。

## 家族の資産とChatGPT接続

[資産画面](family-assets.md)は既存のWeb認証とD1の0016マイグレーションで利用できる。家族Webの許可ユーザー全員が登録口座の残高と履歴を閲覧できるため、許可メール一覧を確認する。家族Webだけを使う場合に追加Secretは不要。

予定の `/mcp` と同時に口座をChatGPTに接続する場合だけ次の設定を行う。

1. 既存の `TF_ACCESS_COMMON`、`TF_MCP_ACCESS`、`TF_WEB_ACCESS` を維持する。GitHub ActionsのSecret `TF_ASSET_MCP_ACCESS` に `{"email":"owner@example.test","redirect_uri":"https://chatgpt.com/connector/oauth/example"}` の形式で、本人のメールと新しい接続の正確なコールバックURLを登録する。
2. mainのTerraformを手動でplanし、資産MCP用のAccessアプリが追加され、既存のアプリが維持されることを確認してapplyする。Workerに `ASSET_MCP_ACCESS_TEAM`、`ASSET_MCP_ACCESS_AUD`、`ASSET_MCP_ACCESS_EMAIL`、`ASSET_MCP_RESOURCE` が同期される。
3. 同じWorkerの `https://<ホスト>/asset-mcp` で接続する。最初は本人の口座一覧、履歴、合計の3ツール。本人の口座登録と残高追記が必要なときだけWorkerの実行時に `ASSET_MCP_ALLOW_WRITE=true` を設定する。予定側の書き込み設定は引き継がない。
4. Webと口座MCPの両方でテスト口座を確認する。表示されないときはAccessのissuerとsubが同一か確認する。切り戻すときは新しい接続を解除して書き込みを無効にする。既存の `/mcp` とその設定は残る。資産用Secretを消して既存のAccess設定を意図せず破棄する操作はワークフローが拒否する。
