# AI Family Assistant

家族のLINEグループで会話、記憶、予定の参照・通知を扱うCloudflare Worker。
TypeScript / Hono / Agents Sessions / D1 / Queuesを使用する。

家族のリマインダー・定期通知・タスク・共有リスト・ごみ収集予定は [Web画面](docs/web.md)（`/app/`）からも確認できる。初回はWeb用Cloudflare Accessの設定が必要。

## ローカル開発

Node・pnpm・Terraformのバージョンは[.mise.toml](.mise.toml)に固定している。
`mise install`を使うか、同じバージョンを用意する。

```sh
mise install
pnpm install --frozen-lockfile
cp .dev.vars.example .dev.vars
pnpm hooks:install
pnpm exec wrangler d1 migrations apply DB --local
pnpm dev
```

起動後、Wranglerが表示するURLの`/health`で疎通を確認する。
LINE認証の設定前でもhealthは利用できる。実LINEのWebhookには公開HTTPS URLが必要。

[.dev.vars.example](.dev.vars.example)に従ってローカルの値を設定する。アプリは`.env`を併用しない。

| 設定 | 用途 |
| --- | --- |
| `LINE_CHANNEL_SECRET` | Webhook署名検証 |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE返信・Push |
| `LINE_ALLOWED_GROUP_ID` | 返信を許可する家族グループ |
| `TAVILY_API_KEY` | 任意。Web検索 |
| `GH_IMPROVEMENT_TOKEN` | 任意。承認された改善のActions起動 |

Botの名前・愛称・役割・口調は [assistant-config.ts](src/application/prompts/assistant-config.ts) で変更する。変更後は再デプロイする。[呼びかけの判定例](docs/conversation-threads.md#名前と愛称)

AI binding・Gateway ID・DB・Queue・DO bindingは[wrangler.jsonc](wrangler.jsonc)に定義する。
GoogleキーはGatewayのStored Keysへ登録する。[初回設定](docs/deployment.md)を参照。
ローカルのAI bindingもリモートを呼ぶ。統合テストではAI・LINE送信をモックする。
`pnpm dev`だけではTerraform管理のQueue consumerを接続しないため、Queue経路は`pnpm test:workers`で検証する。

## 開発コマンド

| コマンド | 内容 |
| --- | --- |
| `pnpm check` | Biome・複雑度・依存方向・ADR形式。書換えなし |
| `pnpm check:complexity` | 新規関数は認知的複雑度15以下、既存超過は悪化禁止（[方針](docs/adr/0030-complexity-and-dependency-maintenance.md)） |
| `pnpm fix` | Biomeの自動修正・整形 |
| `pnpm typecheck` | アプリとruntime非依存層の型検査 |
| `pnpm test` | 単体テスト |
| `pnpm test:workers` | Workers / D1 / DOの統合テスト |
| `pnpm test:improvement-agent` | 自動改善スクリプトのテスト |
| `pnpm verify` | 全チェック・全テスト・ビルド・Terraform書式 |
| `pnpm verify:app` | Terraform不要のアプリ検証（Workers Builds用） |
| `pnpm build` | 配備用の`dist/`を生成。配備はしない |

コードの変更時は`pnpm verify`を実行する。依存更新時は`pnpm-lock.yaml`も更新する。
実データ、APIキー、`.dev.vars`、`.env.cloudflare`、Terraform stateはGitに入れない。
レイヤーと配置先は[アーキテクチャ](docs/architecture.md)、変更時の規約は[AGENTS.md](AGENTS.md)を参照する。

## 配備

Terraformは[GitHub Actionsから手動でplan・apply](docs/deployment.md)を実行できる。
インフラはTerraform、通常のアプリ配備はmainへのpushを契機とするWorkers Builds。
Workers Buildsは検証後に本番D1の未適用migrationを自動適用し、成功した場合だけWorkerを公開する。初回構築・Secret登録・schema更新は[配備手順](docs/deployment.md)に従う。

設定済み環境への手動配備では、ローカルの `pnpm run deploy` はDBを更新しない。未適用分は[手動更新](docs/deployment.md#手動更新)の手順で先に適用する。

```sh
set -a
source .env.cloudflare
set +a
pnpm verify
pnpm run deploy
```

`pnpm run deploy`は生成済みの`dist/index.js`を配備するため、先にビルドを含む検証を行う。
配備後は`/health`と実行ログを確認する。

## ドキュメント

[docsの索引](docs/README.md)から、機能仕様・運用・予算・残タスク・設計判断を参照できる。

## 仕事を任せる

家族の相談から調査や準備を提案することもある。検索と実行は承認後に開始する。自発的な仕事の提案は家族全体で24時間に1回まで、同じ話題では7日間、断った場合は30日間控える。

LINEで「週末の展示を調べて、予算を相談してから回り方をまとめて」と頼み、表示された工程と検索語を確認して承認する。家族の通知予定・タスク・リスト、同じ話題の調査、Web検索、選択式の質問、日時待ちを最大6工程まで組み合わせる。質問には7日以内にボタンで回答する。ボタンが消えたらメンションして「回答待ち」。開始・再開は5分ごと。MCPでは書き込みを有効にして `plan_job` を使う。

家族用Webと同じWorkerに `MCP_RESOURCE` を設定済みなら、複数工程の結果はLINEに抜粋と「お願い」の資料リンクを送る。未設定なら本文を送る。元の話題で「この資料に雨の日の候補も追加して」と頼むと、対象の版と工程を確認してから更新できる。

## 予約調査

LINEで「明日の朝9時から3日間、週末の展示情報を毎日調べて」と依頼する。目的、外部検索語、開始日時、期間を確認してボタンで承認する。比較が必要な場合は追加検索語も確認する。調査中は同じ話題の他の調査結果を最大3件まで参照できる。既存のTavily、AI Gateway、Queue、Cron、LINE Pushを使用する。新しいD1マイグレーションは不要。家族用Webの[お願い](docs/web.md)で進捗を確認できる。停止は同じ話題で「この調査を止めて」と依頼し、確認ボタンを押す。実行条件は[ADR-0042](docs/adr/0042-research-jobs.md)を参照。

## Remote MCP（dots）

既存Workerの `/mcp` で `MCP_MODE=family` を指定すると、家族の予定、話題、仕事、[資産](docs/family-assets.md)を一つの接続で扱える。**家族が共有した口座の名前、残高、履歴も、ツールを呼び出したMCPクライアントに返る。** 既存の接続でツールを再取得する。資産専用のAccessアプリやTerraformの追加設定は不要。

| ツール | 操作 |
| --- | --- |
| `list_tasks` / `list_reminders` | 担当者別の未完了分（各タスク先頭8件と残件数）・通知予定を確認 |
| `create_task` / `create_reminder` | 単発、日・週・月・年単位と間隔を指定。タスクは完了まで毎日LINE通知 |
| `complete_task` | 本人の指定期限分だけ完了。本人のLINE連携が必要 |
| `change_task` / `change_reminder` | 停止・再開・削除（タスクは全担当者に影響） |
| `update_reminder` | リマインダーのタイトル・日時・周期を変更 |

日時は日本時間。タスク担当はLINEで確定した呼び名を使い、同名や未確定なら登録しない。変更前は一覧からIDとversionを取得し、書き込みごとに一意のkeyを発行する。同じ操作の再送に限り同じkeyを使う。通知は既存の5分CronとLINE Pushに任せる。dotsへの定期送信はない。

### 仕事と話題の共有

家族モードでは追加設定は不要。dotsでツールを再取得する。接続先に家族の全話題のタイトル・要約、調査の目的・結果・実行状況が渡る。発言原文、LINE ID、個人口座は含めない。

- `list_threads` と `get_thread` で話題を探し、`list_agent_jobs` で予約調査を確認する。
- `MCP_ALLOW_WRITE=true` の場合は `create_agent_job` と `cancel_agent_job` も有効。既に予定の書き込みを許可している場合も同じ。MCPで登録するとLINE上での追加確認なしで指定日時に検索語がTavilyに送られ、結果が家族LINEに届く。クライアント側で操作内容を確認する。
- 登録時は `goal`、`query`、比較用の任意の `extraQuery`、日本時間の `at`（秒は00、末尾は+09:00）、`days`（1〜30）、一意な `key` を指定する。`thread` 省略で新規話題。停止時は最新一覧の `id` と `version` を使う。MCPの接続解除後も登録済み調査は継続する。話題を削除すると調査も消える。再送による復活を防ぐため、操作キーのハッシュだけを削除後30日間保持する。

### 設定と認証

Cloudflare Accessの[Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)を使う。Googleは本人のログイン、AccessはMCPのOAuth認可とDiscovery、WorkerはAccessの署名済みJWTの検証を担当する。Googleの秘密鍵やdotsのアクセストークンをWorkerに登録しない。

1. Cloudflare Zero Trustでチーム名を確認する。Google CloudでOAuth同意画面を設定し、テスト中は本人をテストユーザーに追加する。ウェブアプリ用OAuthクライアントを作り、承認済みのJavaScript生成元に `https://<team>.cloudflareaccess.com`、Google側の承認済みリダイレクトURIに `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback` を登録する。
2. [CloudflareのGoogle連携手順](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/)に従い、Zero TrustのIdentity providersにGoogleを追加する。Googleのclient IDとsecretはここに入力する。ログインテスト後、Cloudflare側のGoogle IdPのUUIDを控える。
3. ChatGPTのカスタムMCP登録画面で[実際のOAuthコールバックURL](https://developers.openai.com/plugins/build/auth)を確認する。これがAccess側で許可するURL。Google用のURLと混同しない。確認できないときにワイルドカードで開放しない。
4. Actionsで管理する場合は[Access設定の移行と同期](docs/deployment.md#access設定の移行と同期)でplanとapplyを実行し、次のローカル手順を省略する。下表の `MCP_ACCESS_*` 3件は自動同期される。

ローカルで管理する場合のみ次を行う。

1. `infra/terraform.tfvars.example` の `balance_access` をGit対象外の `infra/terraform.tfvars` に追記し、Google IdPのUUID、本人のメールアドレス、ChatGPTのコールバックURLを指定する。Accessのアプリとポリシーを編集できるTerraform用トークンを使う。メールはstateにも入るためstateとplanは非公開で管理する。
2. [R2認証用の関数](docs/deployment.md#terraformのr2バックエンド)を定義し、`family_terraform init` → `family_terraform plan` で対象を確認し、意図した変更のみなら `family_terraform apply`。対象は既存Workerの `/mcp` のみ。Worker全体のAccessを有効にするとLINE Webhookも遮断される。以後も同じtfvarsを使う。設定を外すとAccessアプリが削除対象になる。

| Worker設定 | 値 |
| --- | --- |
| `MCP_RESOURCE` | `https://<worker>.<subdomain>.workers.dev/mcp`（末尾スラッシュなし） |
| `MCP_ACCESS_TEAM` | チーム名のみ。例 `example` |
| `MCP_ACCESS_AUD` | `family_terraform output -raw balance_access_aud` の結果。アプリ固有のAUDタグ |
| `MCP_ACCESS_EMAIL` | Googleでログインする本人のメール。Accessポリシーと完全一致させる |
| `MCP_MODE` | `family`（家族の予定・話題・仕事・資産）。既存の `schedules` は資産を公開せずに継続 |
| `MCP_ALLOW_WRITE` | 既定は読み取り専用。文字列 `true` で口座登録・残高追記を含む変更操作を許可 |
| `MCP_LINE_USER_ID` | 任意。Google認証する本人のLINEユーザーID（Uから始まる33文字）をSecretに設定。「自分」への割当と本人の完了に必要。他人のIDを設定しない |

先頭5項目またはDBが未設定ならWorkerは503で拒否する。本番はWorkerの実行時Secretsに設定する（例 `pnpm exec wrangler secret put MCP_ACCESS_EMAIL`）。ビルド変数には入れない。書き込み設定は本人の全接続に共通。家族MCPには既存の `LINE_ALLOWED_GROUP_ID` と `CONVERSATIONS` も必須。

### ローカル検証

外部OAuthの登録前でも、架空の署名鍵・ユーザー・残高を使うWorkers統合テストで初期化からツール実行まで確認できる。本番DBや銀行への通信はしない。

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run --config vitest.workers.config.ts tests/integration/schedule-mcp.test.ts tests/integration/balance-mcp.test.ts
pnpm verify
```

テストは公式SDKのClient＋StreamableHTTPClientTransportをローカルWorkerのHono入口に接続する。署名検証は本物のJWT検証、D1はローカル、鍵はテスト中だけ生成する。外部OAuthのブラウザ認可・dot実機接続を代替するものではない。

通常のローカルWorkerへmigrationを適用して起動する場合:

```sh
pnpm exec wrangler d1 migrations apply DB --local
pnpm dev
curl -i http://localhost:8787/mcp
```

未設定なら503。設定済みでもlocalhostは公開URLと異なるため403。同一URLで署名済みAccess JWTがなければWorkerは401。ローカルでAccessを模擬するのはテスト内だけ。Terraformは `terraform -chdir=infra test -filter=tests/balance-access.tftest.hcl` でモック検証できる。

### 本番反映とdotへの登録（ユーザー側で実施）

Workerの配備とdotの接続確認は別々に行う。

1. `pnpm exec wrangler d1 migrations list DB --remote` で適用状況を確認する。通知の登録・変更には `0011_reminder_event_time.sql` が必要。mainの自動配備では口座用テーブルを作る0010も未適用なら実行する。予定モードから口座機能は利用できない。
2. 上記のAccessとWorkerを設定し、登録・保存には MCP_ALLOW_WRITE=true を指定する。`pnpm verify`の後、通常のWorkers Builds、または`pnpm build` → `pnpm run deploy`で配備する（このリポジトリはpushが配備の契機になる）。
3. 公開URLに対して `curl -i -H "Accept: application/json" "$MCP_RESOURCE"` を実行する。401とAccess発行の `WWW-Authenticate` の両方を確認する。ヘッダーの示すDiscovery先が取得でき、同じホストの `/health` は認証なしで200になることを確認する。401だけならAccessを経由していない可能性がある。
4. ChatGPTの **Plugins → ＋ → Add custom MCP server** で名前とServer URL（`/mcp`）を入力し、認証は **OAuth** を選ぶ。動的クライアント登録（DCR）を使い、本人のGoogleアカウントでログインして同意する。No authenticationは選ばない。
5. そのプラグインを自分のdotで利用可能にし、読み取り・書き込みの権限と承認設定を確認する。画面や利用可否はアカウント・ワークスペース権限に依存する。プラグインがdotに出ない場合はアカウント側の利用条件を確認し、認証を外して回避しない。
6. 予定モードでは「家族のタスクとリマインダーを一覧にして」でLINEと照合する。書き込み確認は十分先の架空の予定を登録し、LINEで一覧確認後、通知前に削除する。本人完了のテストは実際の担当者と連携IDの一致を確認してから行う。

[OpenAI公式の登録手順](https://developers.openai.com/api/docs/guides/custom-mcp-server)、[dotsの接続アプリと権限](https://learn.chatgpt.com/docs/enterprise/dots-admin-guide)を参照（2026-11-03確認）。

### 家族の資産

既存D1の未適用分（0010、0016を含む）を適用する。手動配備は[手動更新](docs/deployment.md#手動更新)を参照。MCPを使う場合は `MCP_MODE=family` を設定する。新規口座は家族で共有され、グループ未設定の記録は表示・集計しない。[切り替え時の確認事項](docs/compatibility-cleanup.md)を参照。

| ツール | 引数・結果 |
| --- | --- |
| `create_account` | `display_name` → 内部UUID。実口座番号・ログイン情報は入力しない。応答不明時はlist_accountsで確認してから再登録 |
| `list_accounts` | 引数なし → 家族の口座一覧 |
| `record_balance` | `account_id`, `balance_yen`, `as_of`, `idempotency_key` → 保存記録 |
| `list_balance_history` | `account_id`, `from`, `to`, `limit`（既定50、最大100）。期間両端を含み、基準日時の降順 |
| `get_balance_summary` | 引数なし → 集計対象口座ごとの最新記録、純資産の合計。未記録と符号不一致（invalid=true）は除外。complete=false の場合は注記も確認 |

「接続確認用口座を登録」→「その口座の2026年11月3日9時（日本時間）の残高は123,456円。保存して」→「最新記録と合計」→「11月1日から4日までの履歴」で確認する。年・時刻・タイムゾーンが不明ならdotに確認させる。`as_of`例は`2026-11-03T09:00:00+09:00`。

- `balance_yen`は±9,007,199,254,740,991以内の整数円。JPYのみ。合計`total_yen`は精度保持のため**整数の10進文字列**で返す。集計可能な記録がなければnull。
- `recorded_at`はサーバー保存日時。日時はUTCの`Z`形式に正規化する。最新は`as_of`が最大の記録。同じ基準日時の訂正は新しい冪等キーで追記し、DB連番`sequence`が大きい記録を優先する。
- 冪等キーは英数字・`_`・`-`の8〜128文字。同じ操作の通信再送には同じキーを使う。同じ登録者の口座への同一利用者・キー・内容の再送は元の記録を返し、内容が違えば`idempotency_conflict`。基準日時の表記が違っても同じ瞬間なら同内容として扱う。
- `source=user_reported`, `bank_verified=false`。合計は異なる基準日時の記録を含み得るため、「現在の実残高」や「銀行確認済み」と表現しない。
- `account_not_found`は不存在と別グループを区別しない。書き込みツールが見えない場合はWorkerの書き込み設定を確認し、ツール一覧を再取得する。詳細エラーや本文・残高をWorkerログに記録しない。
