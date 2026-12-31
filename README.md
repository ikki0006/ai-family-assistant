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

## Remote MCP（dots）

既存Workerの `/mcp` で、家族の予定、共有リスト、話題、仕事、保存資料、[資産](docs/family-assets.md)を一つの接続で扱える。**家族が共有した口座の名前、残高、履歴も、ツールを呼び出したMCPクライアントに返る。** 既存の接続でツールを再取得する。資産専用のAccessアプリやTerraformの追加設定は不要。

| ツール | 操作 |
| --- | --- |
| `list_tasks` / `list_reminders` | 担当者別の未完了分（各タスク先頭8件と残件数）・通知予定を確認 |
| `create_task` / `create_reminder` | 単発、日・週・月・年単位と間隔を指定。タスクは完了まで毎日LINE通知 |
| `complete_task` | 本人の指定期限分だけ完了。本人のLINE連携が必要 |
| `change_task` / `change_reminder` | 停止・再開・削除（タスクは全担当者に影響） |
| `update_reminder` | リマインダーのタイトル・日時・周期を変更 |
| `list_collections` / `manage_collection` | [共有リスト](docs/lists.md)を参照し、取得した版に対して変更 |
| `get_garbage_schedule` | 収集予定を確認 |
| `list_threads` / `get_thread` | 家族の話題と要約を参照 |
| `list_agent_jobs` / `create_agent_job` / `plan_job` / `cancel_agent_job` | [調査・仕事](docs/jobs.md)の参照、計画、停止 |
| `list_spaces` / `read_saved_document` | 保存先と資料の版を参照 |

予定ツールの日時は日本時間。タスク担当はLINEで確定した呼び名を使い、同名や未確定なら登録しない。変更前は一覧からIDとversionを取得し、書き込みごとに一意のkeyを発行する。同じ操作の再送に限り同じkeyを使う。通知は既存の5分CronとLINE Pushに任せる。dotsへの定期送信はない。

ツールの実行結果は従来の本文と `structuredContent` で返る。まずMCPの `isError` を確認し、実行結果の `status` を判定する。SDKによる入力拒否などでは構造化結果がないこともある。

| status | ok | isError | 扱い |
| --- | --- | --- | --- |
| success | true | false | 成功。予定一覧は `data.rows` にID・版・日時を含む |
| partial | false | false | 一部保存済み。口座ごとの `data` と `counts` を確認し、成功分は再送しない |
| error | false | true | 操作が拒否された。理由の `code` や本文を確認する |

リスト・資料の変更前にはMCPクライアントで利用者に確認する。共有リストは同じ版・同じ引数の再送に `replayed: true` を返す。再送結果の版は操作時点のもの。次の変更前に最新の一覧を取得する。

接続の調査にはWorkerログの `mcp_request` を使う。`method=tools/list` で `outcome=success` かつ `toolCount=26`（LINE本人連携時は27）なら一覧の生成に成功している。HTTP 200でも `rpc_error`、`tool_error`、`partial` は区別する。診断には固定のメソッド分類・HTTP状態・結果分類・ツール数・スキーマ版・経過時間だけを残す。Accessの公開鍵は発行元ごとにWorker内で再利用し、署名・有効期限・対象アプリ・許可メールは毎回検証する。

### 設定と認証

Cloudflare Accessの[Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)を使う。Googleは本人のログイン、AccessはMCPのOAuth認可とDiscovery、WorkerはAccessの署名済みJWTの検証を担当する。Googleの秘密鍵やdotsのアクセストークンをWorkerに登録しない。

1. Cloudflare Zero Trustでチーム名を確認する。Google CloudでOAuth同意画面を設定し、テスト中は本人をテストユーザーに追加する。ウェブアプリ用OAuthクライアントを作り、承認済みのJavaScript生成元に `https://<team>.cloudflareaccess.com`、Google側の承認済みリダイレクトURIに `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback` を登録する。
2. [CloudflareのGoogle連携手順](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/)に従い、Zero TrustのIdentity providersにGoogleを追加する。Googleのclient IDとsecretはここに入力する。ログインテスト後、Cloudflare側のGoogle IdPのUUIDを控える。
3. Accessの動的クライアント登録では [ChatGPT](https://developers.openai.com/plugins/build/auth) の `https://chatgpt.com/connector/oauth/*` と [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) の `https://claude.ai/api/mcp/auth_callback` だけを許可する。ClaudeはカスタムコネクタでOAuthの自動登録 (DCR) を選ぶ。MCPのログイン許可は設定済みの家族メールに限定する。自分で作成した接続だけを承認する。
4. Actionsで管理する場合は[Access設定の移行と同期](docs/deployment.md#access設定の移行と同期)でplanとapplyを実行し、次のローカル手順を省略する。下表のMCP認証用Secretsは自動同期される。

ローカルで管理する場合のみ次を行う。

1. `infra/terraform.tfvars.example` の `balance_access` をGit対象外の `infra/terraform.tfvars` に追記し、Google IdPのUUIDと許可する家族のメールアドレスを指定する。Accessのアプリとポリシーを編集できるTerraform用トークンを使う。メールはstateにも入るためstateとplanは非公開で管理する。
2. [R2認証用の関数](docs/deployment.md#terraformのr2バックエンド)を定義し、`family_terraform init` → `family_terraform plan` で対象を確認し、意図した変更のみなら `family_terraform apply`。対象は既存Workerの `/mcp` のみ。Worker全体のAccessを有効にするとLINE Webhookも遮断される。以後も同じtfvarsを使う。設定を外すとAccessアプリが削除対象になる。

| Worker設定 | 値 |
| --- | --- |
| `MCP_RESOURCE` | `https://<worker>.<subdomain>.workers.dev/mcp`（末尾スラッシュなし） |
| `MCP_ACCESS_TEAM` | チーム名のみ。例 `example` |
| `MCP_ACCESS_AUD` | `family_terraform output -raw balance_access_aud` の結果。アプリ固有のAUDタグ |
| `MCP_ACCESS_MEMBERS` | 家族の `[{"email":"one@example.test","line_user_id":"U..."}]` 形式のJSON配列。Accessポリシーのメールと完全一致。LINE IDは本人確認済みの任意項目 |
| `MCP_ACCESS_EMAIL` / `MCP_LINE_USER_ID` | 既存の単一ユーザー移行用。`MCP_ACCESS_MEMBERS` が未設定または明示的に `legacy` の場合だけ使用 |

URL・チーム・AUD・有効なメンバー設定またはDBが未設定ならWorkerは503で拒否する。本番はWorkerの実行時Secretsに設定する（例 `pnpm exec wrangler secret put MCP_ACCESS_MEMBERS`）。LINE未連携の場合は家族共有の読み書きを利用できるが、「自分」の担当指定と本人の完了は拒否する。ビルド変数には入れない。**認証済みのMCP接続は予定・共有リストの変更や削除、調査の登録・停止、資料の改訂、口座登録・残高追記も行える。** 操作前の確認は接続先のクライアントで設定する。家族MCPには既存の `LINE_ALLOWED_GROUP_ID` と `CONVERSATIONS` も必須。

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

1. `pnpm exec wrangler d1 migrations list DB --remote` で適用状況を確認する。通知の登録・変更には `0011_reminder_event_time.sql` が必要。mainの自動配備では資産用の0010・0016・0019も未適用なら実行する。
2. 上記のAccessとWorkerを設定する。`pnpm verify`の後、通常のWorkers Builds、または`pnpm build` → `pnpm run deploy`で配備する（このリポジトリはpushが配備の契機になる）。
3. 公開URLに対して `curl -i -H "Accept: application/json" "$MCP_RESOURCE"` を実行する。401とAccess発行の `WWW-Authenticate` の両方を確認する。ヘッダーの示すDiscovery先が取得でき、同じホストの `/health` は認証なしで200になることを確認する。401だけならAccessを経由していない可能性がある。
4. ChatGPTの **Plugins → ＋ → Add custom MCP server** で名前とServer URL（`/mcp`）を入力し、認証は **OAuth** を選ぶ。動的クライアント登録（DCR）を使い、本人のGoogleアカウントでログインして同意する。No authenticationは選ばない。
5. そのプラグインを自分のdotで利用可能にし、読み取り・書き込みの権限と承認設定を確認する。画面や利用可否はアカウント・ワークスペース権限に依存する。プラグインがdotに出ない場合はアカウント側の利用条件を確認し、認証を外して回避しない。
6. 「家族のタスクとリマインダーを一覧にして」でLINEと照合する。書き込み確認は十分先の架空の予定を登録し、LINEで一覧確認後、通知前に削除する。本人完了のテストは実際の担当者と連携IDの一致を確認してから行う。

[OpenAI公式の登録手順](https://developers.openai.com/api/docs/guides/custom-mcp-server)、[dotsの接続アプリと権限](https://learn.chatgpt.com/docs/enterprise/dots-admin-guide)を参照（2026-11-03確認）。

### 家族の資産

既存D1の未適用分（0010、0016、0019、0020、0021〜0028を含む）を適用する。手動配備は[手動更新](docs/deployment.md#手動更新)を参照。[目的別の積み立て・支出・家計・ライフプラン・今月の提案](docs/family-finance-plan.md)は家族Webの「資産」で確認できる。[LINEでの家計入力](docs/family-assets.md#家族lineで記録する)はCSV・写真・PDFに対応する。画像とPDFは明細の判定のためGeminiに送信する。新規口座は家族で共有され、グループ未設定の記録は表示・集計しない。[切り替え時の確認事項](docs/compatibility-cleanup.md)を参照。

| ツール | 引数・結果 |
| --- | --- |
| `create_account` | `display_name`、任意の `profile` と `moneytree`、再送用の `idempotency_key` → 内部UUID。実口座番号・ログイン情報は入力しない |
| `list_accounts` | 引数なし → 家族の口座一覧。分類・名義・version・Moneytree口座IDと金融機関キーの対応を含む |
| `set_moneytree_link` | `account_id`, `version`, `moneytree` → 対応の設定・解除（null） |
| `sync_moneytree_balances` | `observed_at`, `entries` → 紐づけ済みの円口座を最大20件同期、口座ごとの結果を返す |
| `propose_moneytree_household` | 先月の連携預金から[家計を自動集計](docs/family-assets.md#moneytreeの家計自動集計)。未分類がある場合だけ要確認 |
| `record_balance` | `account_id`, `balance_yen`, `as_of`, `idempotency_key` → 保存記録 |
| `list_balance_history` | `account_id`, `from`, `to`, `limit`（既定50、最大100）。期間両端を含み、基準日時の降順 |
| `get_balance_summary` | 引数なし → 集計対象口座ごとの最新記録、純資産の合計。未記録と符号不一致（invalid=true）は除外。complete=false の場合は注記も確認 |

[Moneytreeの初回設定とdots用の定期同期プロンプト](docs/family-assets.md#moneytree同期)。Workerに銀行やMoneytreeの認証情報を登録する必要はない。MCP v2では、Moneytreeの口座ごとの `id` を `moneytree_account_id` に渡す。口座番号や愛称を渡さない。

「接続確認用口座を登録」→「その口座の2026年11月3日9時（日本時間）の残高は123,456円。保存して」→「最新記録と合計」→「11月1日から4日までの履歴」で確認する。年・時刻・タイムゾーンが不明ならdotに確認させる。`as_of`例は`2026-11-03T09:00:00+09:00`。

- `balance_yen`は±9,007,199,254,740,991以内の整数円。JPYのみ。合計`total_yen`は精度保持のため**整数の10進文字列**で返す。集計可能な記録がなければnull。
- `recorded_at`はサーバー保存日時。日時はUTCの`Z`形式に正規化する。最新は`as_of`が最大の記録。同じ基準日時の訂正は新しい冪等キーで追記し、DB連番`sequence`が大きい記録を優先する。
- 冪等キーは英数字・`_`・`-`の8〜128文字。同じ操作の通信再送には同じキーを使う。同じ登録者の口座への同一利用者・キー・内容の再送は元の記録を返し、内容が違えば`idempotency_conflict`。基準日時の表記が違っても同じ瞬間なら同内容として扱う。
- 記録ごとの取得元は `source=user_reported` または `moneytree`。集計時の混在は `mixed`、記録なしは null。常に `bank_verified=false`。合計は異なる基準日時の記録を含み得るため、「現在の実残高」や「銀行確認済み」と表現しない。
- `account_not_found`は不存在と別グループを区別しない。書き込みツールが見えない場合は接続先の権限を確認し、ツール一覧を再取得する。詳細エラーや本文・残高をWorkerログに記録しない。
