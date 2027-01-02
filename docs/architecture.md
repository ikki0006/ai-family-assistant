# アーキテクチャ

core、domain、application、infrastructure、presentation、bootstrapからなる単一のCloudflare Worker。
LINEでの会話と検索、記憶、予定・タスク・リスト、おしごとの実行、スペースへの資料保存を扱う。家族用Webで履歴や資料を参照し、カレンダーや配信、資産も管理できる。MCPは別のAccessアプリで本人を認証し、許可した家族グループの操作を提供する。
会話はグループ別DOのSessionsで30日間保存する。定期通知はCronとD1の設定で処理する。
TerraformでD1、ジョブ用Queue、DLQを先に定義し、アプリ配備はWorkers Buildsを使う。
Queue consumerとDLQはTerraformで接続する。AI Gatewayの予算制限とCronもTerraformが管理する。

[家族用Web](web.md)は同じWorkerから配信する。Web専用コードは `web/src` に閉じる。

| Webの層 | 責務 |
| --- | --- |
| domain | 家族向けの表示データ、JSTの日時、資料の行差分 |
| application | 読み込みポート、状態別の選択・日付別の整理 |
| infrastructure | Hono RPCクライアント。サーバーからはWebApi型だけをimport |
| presentation | Reactの画面、TanStack Query、共通UI、テーマ |
| bootstrap | TanStack Routerとアダプターの注入 |

`pnpm check` は依存方向、UIからの直接通信、永続ストレージ、HTML挿入、色の直書きなどを検査する。内側の2層はDOM・外部パッケージに依存しない。Tailwind v4専用構文のテーマCSSはViteで処理する。ブラウザテストはPRのWeb checksで実行する。

```text
src/
├── core/                      FailureCodeなど、層に依存しない共通定義
├── domain/reminders/          繰り返し日時の純粋な計算
├── domain/jobs/               おしごとの計画・実行状態・次回日時
├── application/
│   ├── ports/                 ReplySender、TextGenerator、GenerationQueueなど外部依存の契約
│   ├── health/                ヘルスチェック
│   ├── conversation/          会話入力、回答、検索、DB参照結果の組み立て
│   ├── agent/                 会話ごとの参照候補・変更案・承認
│   ├── schedules/             LINEとMCPの予定一覧・操作
│   ├── tools/                 予定ツールの定義と実行結果
│   ├── lists/                 共有リストの版照合と操作
│   ├── jobs/                  調査・改訂・保存先の提案と確認
│   ├── improvements/          改善依頼の確認・承認
│   ├── prompts/               秘書・要約のデフォルト指示
│   ├── memory/                非同期要約・長期記憶の抽出と操作
│   ├── reminder/              収集日の判定とPush通知
│   ├── reminders/             LINEからの通知管理・配信
│   └── privacy/               後続の個人情報処理
├── infrastructure/
│   ├── line/                  署名検証とLINE APIへの返信
│   ├── persistence/d1/        生成・通知の重複防止、予定、収集設定、長期記憶
│   ├── memory/                Sessionsと削除・保持期限のRepository
│   ├── ai/                    AI bindingとGateway経由の接続
│   ├── github/                承認した改善のActions起動
│   ├── search/                Tavily接続
│   ├── privacy/
│   └── queue/
├── presentation/
│   ├── tools/                 共通入力スキーマとチャネル別の変換
│   ├── router/                HTTPの受信、入力検証、応答変換
│   ├── queue/                 Queueジョブの入力検証
│   └── scheduled/
├── bootstrap/                 環境変数を受け取り、実装を注入
└── index.ts                   Workerエントリーポイント
```

機能のないディレクトリには配置先を示す`.gitkeep`だけを置く。
domain/remindersには繰り返し日時計算を置く。専用entityクラスは設けない（ADR-0015）。
現在のD1アクセスはSQL Repository。Drizzle導入時の推論型利用はADR-0005の方針であり、まだ導入していない。
型の参照とSQLの実行は分け、SQLはRepositoryへ閉じ込める。

## 依存方向

```mermaid
flowchart LR
  P[presentation] --> A[application]
  I[infrastructure] --> Ports[application/ports]
  A --> C[core]
  A --> D[domain]
  D --> C
  B[bootstrap] --> P
  B --> A
  B --> I
```

applicationはLINE APIもWorkersのBindingsも知らず、portsの契約だけを利用する。
署名検証器と返信処理はbootstrapからrouterへ注入する。
依存方向は[dependency-cruiser](../.dependency-cruiser.cjs)で検査する。ツールの定義と入力スキーマは実行処理に依存しない。仕事の実行処理には読み取り関数を注入し、予定変更や改善実行への直接依存を禁止する。

家族DOが会話単位の状態と排他制御を持つ。[受付で文脈と目的を確定](adr/0081-conversation-turn.md)するのは `accept-turn.ts`、回答に必要な依存の組み立ては `conversation-turn.ts`、ツールの選択と実行計画は `run-agent.ts`、LINEで確定した操作は `line-operations.ts`、記憶の整理は `conversation-memory.ts`、通知配信は `family-notifications.ts` が担当する。LINEとMCPの操作範囲は[ツール対応表](conversation-threads.md#ツール)、承認と再開は[仕事と資料](jobs.md)を参照。
coreは他層や外部パッケージに依存しない。domainはcoreを参照できる。

## LINEの処理

1. 生の本文の署名を検証する。
2. ZodでWebhookを検証し、受信形式をapplicationの入力へ変換する。
3. グループではbot宛てのメンション、許可対象、コマンドを確認する。
4. `ping`、記憶コマンド、改善の確認・承認は専用処理。会話生成が必要な場合はQueueへ保存してからWebhookを完了する。
5. consumerで許可グループを再確認する。通常会話は家族DOで原文と世代を検証した後、D1でイベントIDを確保する。未確保のまま呼び出しに失敗した場合は[1回だけ再試行する](adr/0047-generation-retry.md)。DOで通知操作・予定参照の要否を判定し、必要な回答をGeminiで生成する。
6. 短い生成はReply、受信後45秒以降はPushで回答を送る。

家族DOが許可グループの照合と排他制御を担う。[LinePostbacks](../src/bootstrap/line-postbacks.ts) はボタンを一度だけ消費して処理し、会話への回答と改善の承認だけを受信処理へ戻す。[LineOperations](../src/bootstrap/line-operations.ts) が会話からの操作案と改善の承認を処理する。

会話保存と返信判定を分ける。botへのメンション・引用返信には回答する。
非メンションの通知関連候補はAIが参加の要否を判断し、不要なら沈黙する。スタンプは入口で無視する。
[家族への声かけ](proactive.md)も同じCronとQueueを使う。設定はD1、話題の次の行動と配信記録は家族DOで管理する。

通知操作はD1へ保存し、5分Cron→Queue→家族DOからPushする。送信直前に状態とversionを照合する。
許可グループの直近履歴と要約をAI Gateway経由でGeminiへ送る。
本文と送信済み回答をDOへ保存する。QueueとDLQには本文を含めず、会話IDと世代番号を保持する。

## おしごととスペース

[スペースと会話の関係](adr/0049-space-relations.md)を段階的に適用する。下表は既存の保存先を示す。

```mermaid
flowchart LR
  T[話題] -->|依頼元| J[おしごと]
  J --> R[実行]
  R -->|公開した場合| V[版]
  D[資料] -->|履歴| V
  S[スペース] -->|保存| D
  J -. 保存予約・更新対象 .-> S
```

例えば旅行のしおりを作った依頼と、別の会話から料金を追記した依頼は、同じ資料の第1版と第2版をそれぞれ指す。旅行スペースには資料が1件、関連するおしごとが2件ある。会話を丸ごと旅行スペースに移さず、依頼元の話題に戻れるようにする。

| 対象 | 正本と寿命 |
| --- | --- |
| 会話の話題 | 家族DOの `threads`。原文30日、話題要約180日。実行中のおしごとがあれば話題の自然削除を保留する |
| おしごと | 同じDOの `research_jobs` が計画と現在の状態、`research_runs` が各回の履歴を持つ。定期調査の結果は `research_results` に残す |
| 資料 | `documents` が資料と保存先、`document_revisions` が各版の本文を持つ。公開済みの版だけを読む |
| スペース | 家族が保存した資料のまとまり。元の話題が自然失効しても版を保持する。送信取消・明示削除・リセットには削除規則を適用する |

LINEでの依頼では、家族が対象や計画を承認した後に実行を登録する。Cronが期限を迎えた依頼をQueueに送り、家族DOがジョブIDと世代を照合して処理する。定期調査の自動追記は承認済みの版を起点とし、LINE配信後に版を公開する。他の改訂が入ると追記を停止する。

WebはAccessで認証し、一覧・版・実行履歴を読み取る。実行と版は別々の参照を持ち、同じ定期調査から複数の版をたどれる。詳細は[Webの操作](web.md)、[保存と移行](adr/0044-report-storage.md)、[版の承認](adr/0046-watch-approval.md)を参照する。

[PR #22時点の設計レビュー](architecture-review-22.md)に、未対応のリスクと検証案をまとめた。

## 回答と記憶整理

回答は直近の会話、保存済みの話題別要約、関連するD1の長期記憶を参照する。回答前に要約はしない。会話入力は指示文を含めて32,000バイト以内に収める。最新発言と引用、直前の応答を優先し、同じ話題の調査状況と保存先候補は収まる分だけ加える。
既存の5分Cronが未処理会話を確認し、Queue経由で別のGemini呼び出しによる整理を行う。
整理結果はコードで検証してから反映する。LLM待ちの間は会話のロックを保持しない。
記憶一覧と予定一覧はDBから直接作成する。期限・削除・容量は[記憶仕様](memory.md)を参照する。

自己改善は明示メンションの要望・承認からGitHub Actionsへ渡す独立した経路。GPT-6.3 Astraによる実装とGeminiによるレビュー、隔離した検証、Draft PR作成までを行う。通常会話の履歴や本番Secretsは実装AIへ渡さない。現在の受付・修正範囲は[自己改善](improvements.md)、判断の履歴は[ADR-0018](adr/0018-approved-improvements.md)と[ADR-0021](adr/0021-conversation-tools-and-improvements.md)。

## 記憶とツールの分担

| 情報 | 正本・使い方 |
| --- | --- |
| 直近の会話・話題別要約 | DO。回答の背景として参照 |
| 明確な好み・習慣など | D1の長期記憶。関連するものを回答へ選択 |
| 登録通知・ゴミ収集設定 | D1。予定の質問時に予定ツールで取得 |
| 外部の最新情報 | 必要時にTavily検索 |
| コードの変更依頼 | 個別承認した仕様または家族設定で許可した自動改善の固定仕様をGitHub Actionsへ送る |

ツール名と入力を検証してから、対応する処理が注入済みのRepositoryを呼ぶ。モデルがSQLや任意のツールを実行するものではない。取得結果は当該回答の参考データであり、長期記憶へ自動複製しない。範囲制限・省略を明示する。
詳細は[通知](reminders.md)、[記憶](memory.md)、[AI・検索](ai.md)を参照する。

## 判断の記録

採用理由、変更履歴、残る制約は[ADR一覧](adr/README.md)に記録する。
特に[ADR-0005](adr/0005-small-application-boundaries.md)が現在のレイヤー構成を定義する。

### 秘書の判断と検証

- 会話の自発参加と朝夕・追加の提案は家族DOの配信履歴と話題を共有する。発言、予定、仕事、資料はそれぞれの正本で有効性を検証する。明示依頼と約束済みの通知は提案の制限から独立する。
- おしごとは承認時の工程と任意の完了条件を保持する。条件未達時は承認された参照先だけを補う。[おしごとの仕様](jobs.md)と[ADR-0060](adr/0060-secretary.md)を参照。
- 終了記録と明示反応から[改善を相談する候補](assistant-review.md)を作る。提案への反応、おしごとの実行承認、改修PRの作成承認は別々に扱う。
