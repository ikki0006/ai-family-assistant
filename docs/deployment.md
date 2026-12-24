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
| Build variable `NODE_VERSION` | `22.22.3` |
| Build variable `PNPM_VERSION` | `10.11.0` |
| Build variable `SKIP_DEPENDENCY_INSTALL` | `1` |

Build用の認証トークンと実行時Secretは別管理。`.env.cloudflare`はアップロードしない。
BuildではTerraform applyやDB migrationを行わない。push後はBuild履歴と`/health`を確認する。現在Git連携設定をTerraformで管理する実装はない。

## DB更新・旧版からの移行

### GitHub Actionsから本番D1を更新する

初回はリポジトリの Settings → Environments で `production-d1` を作り、Deployment branches and tags でブランチ `main` だけを許可する。Environment secrets に次の2件を登録する。

- `CLOUDFLARE_ACCOUNT_ID` は対象アカウントのID。
- `CLOUDFLARE_D1_API_TOKEN` は対象アカウントの D1 Edit 権限に絞った専用トークン。Worker配備やTerraform用のトークンは流用しない。list と apply は同じ認証情報を使う。

1. Actions → 本番D1マイグレーション → Run workflow でブランチ `main`、operation `list`、confirmation 空欄で実行する。既存の `d1_migrations` を SELECT し、実行結果の Summary に未適用のSQLファイル名を表示する。管理テーブルがない新規DBは下のWrangler手順を使う。
2. 未適用が0件なら終了する。対象のSQLをすべて確認し、稼働中のWorkerと互換性があることを確かめる。例として `0011_reminder_event_time.sql` は既存の通知に影響しないNULL許容列を追加する。ほかの未適用ファイルも一緒に適用される。
3. Summary の `APPLY` から始まる確認文字列をコピーする。もう一度 Run workflow で `main`、`apply` を選び、confirmation に貼り付ける。入力欄にトークンは書かない。これは実行者本人による確認で、別の担当者の承認が必要な場合はEnvironmentのRequired reviewersも設定する。
4. コミットや未適用一覧が変わった場合は `list` からやり直す。成功時は Summary で適用後の残りが0件と確認できる。失敗時は一部だけ適用済みの可能性があるため、再度 `list` で状態を確認する。Actionsの実行中は別経路で同じDBを更新しない。

pushやPRのマージではこの処理は動かない。新しい列を使うWorkerは、先に互換性のあるSQLだけをmainへ入れて適用してから配備する。

### Wranglerから更新する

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

生成イベントIDはD1で先に確保し、同一イベントで再生成しない。古い生成ジョブは10分で対象外。再質問は新しいメンションとして送る。
Queueはbatch 1・同時consumer 2・`max_retries=0`。ハンドラは失敗時にretryを要求するが、Queueの設定に従いDLQへ送られる。通知は次のCron、記憶整理はリース切れ後のCronでも回収する。
Queue/DLQには本文を含めず、会話参照・グループID・reply tokenなどを保持する。必要に応じてDLQを確認・破棄する。

運用上のエラーは[トラブルシュート](troubleshooting.md)、費用は[AI運用](ai.md)、配備記録は[残タスク](remaining-tasks.md)から参照する。
