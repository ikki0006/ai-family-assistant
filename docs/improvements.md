# 承認付き自己改善

## 依頼と承認

`@bot 回答をもっと短くするようにして`で仕様を確認し、家族グループのメンバーが「承認してPR作成」ボタンを選ぶとGitHub Actionsを起動する。
通常会話・会話記憶はGitHubに渡さず、承認した仕様だけを渡す。個人情報を仕様に含めないこと。
変更対象は`src/{application,domain,core,bootstrap,infrastructure}/`のTSと`tests/{unit,integration}/`のテスト、最大5ファイル。Geminiが既存の予算Gateway経由で生成・自己レビューし、検証を通った場合のみDraft PRを作る。機能全般の自動実装や自動mergeは行わない。

メンションまたはbotへの引用返信で「それ作れる？」「こういう機能がほしい」と依頼できる。直近の文脈から変更内容を判断し、確認文と承認ボタンを出す。対象が不明なら聞き返す。固定の「改善:」は不要だが互換用に残す。単なる「OK」ではActionsを起動せず、確認した内容のボタンで承認する。通常発言への自発参加では改善依頼を作らない。

## ソースを確認する相談

改善依頼では、固定リポジトリのmainをコミットSHAに固定して関連ファイルを最大4個読み、既存実装に照らして相談する。「今の実装ではどうなってる？」という調査だけでも使える。新規Secretは不要。GitHubには会話本文を送らず、固定のtree/contentsエンドポイントだけをGETする。

不明な要件は質問し、揃ったら調査SHA・参照パス付き仕様を承認する。ソース本文はDBへ保存しない。相談のやり取りは短期会話、承認対象の仕様は既存D1で管理するため、長期間中断した相談を保持する専用ドラフトは未対応。調査はGatewayで選択・回答の最大2回を追加する。

未認証APIのレート制限、サイズ超過、取得・生成失敗では `source_consult_failed` を表示し、承認提案へ進まない。調査したmainと本番配備済みバージョンは別。詳細は[ADR-0029](adr/0029-read-only-source-consultation.md)。

## 設定

1. `migrations/0004_improvements.sql`を含むD1 migrationを配備する。
2. GitHubのSettings → Developer settings → Personal access tokens → Fine-grained tokensで対象リポジトリだけを選び、ActionsをRead and writeにする。
3. Worker Secret `GH_IMPROVEMENT_TOKEN`にそのトークンを登録する。個人IDによる承認者制限は行わず、既存の許可済み家族グループに限定する。ローカルでは同名の`.dev.vars`を使う。
4. Cloudflareで対象アカウントの`AI Gateway → Run`だけを持つ専用APIトークンを発行する。GitHubリポジトリのSettings → Secrets and variables → Actions → Secretsへ`CF_IMPROVEMENT_GATEWAY_TOKEN`として登録する。同画面のVariablesへ`CLOUDFLARE_ACCOUNT_ID`を登録する。Googleキーは既存GatewayのStored Keys/defaultを使う。Terraform管理トークンはActionsに渡さない。
5. Settings → Actions → General → Workflow permissionsでGitHub ActionsによるPR作成を許可する。PR公開jobだけが`contents: write`と`pull-requests: write`を使う。
6. `.github/workflows/improvement.yml`をmainへ反映してから利用する。Workflow/ref/repositoryはコードで固定し、LINEから変更できない。

## 実行と結果の確認

承認期限は24時間。受付結果が不明なときは再送しないため、[実行履歴](https://github.com/ikki0006/ai-family-assistant/actions/workflows/improvement.yml)を確認する。
完成したPRの自動LINE通知は未対応。実行履歴とPull requestsから確認する。

## 実行制限

モデルは[AI運用](ai.md)のGeminiを使う。ソース選択1回・30秒・出力2,000 tokenまで。入力コード80,000文字まで、生成・レビューは各120秒・出力8,000 tokenまで。検証失敗では停止し、自動修正・再試行・他モデルへのfallbackはしない。生成jobは11分、検証jobは10分、公開jobは5分で停止する。費用の共有範囲は[AI運用](ai.md)を参照する。専用トークンでもAI Gateway Run権限はアカウント内の全Gatewayに及ぶため、生成jobのみに渡す。

改善workflowの起動イベントは`workflow_dispatch`のみ。push・PR・scheduleでは起動しない。GitHubの仕様上、Actions権限付きAPIに加え、リポジトリ書込権限を持つユーザーの手動起動も可能。PAT単体でLINE由来を証明するものではない。main保護は別途設定する運用要件。設定済みとは仮定せず、[残タスク](remaining-tasks.md)で確認する。



## 生成できる範囲

許可パスは[scripts/improvement-agent/files.mjs](../scripts/improvement-agent/files.mjs)を正とする。router、Workerエントリーポイント、Workflow、生成スクリプト自身、依存設定、migrationは対象外。最大5ファイル・各30,000文字まで。入力に全文がないファイルへの変更はコードで拒否する。生成内容は人間がレビューする。

PRタイトルとファイルごとの変更理由は日本語。本文には承認した要望、変更理由、検証結果、末尾に追跡IDを載せる。公開jobでは生成したコードを実行しない。

設計判断: [ADR-0018](adr/0018-approved-improvements.md)、[ADR-0021](adr/0021-conversation-tools-and-improvements.md)、[ADR-0024](adr/0024-contextual-improvements.md)。予算は[AI運用](ai.md)を参照する。

## 生成の流れと失敗の確認

許可済みパス一覧から関連する最大12ファイルを選び、全文を80000文字以内で取得する。その後、小さな文字列置換で最大5ファイルを修正する。選択・生成・レビューの計3回、指摘がある場合だけ修正と再レビューを加え、最大5回Gatewayを呼ぶ。全文未提示・曖昧な置換・範囲外の変更は拒否する。

生成ステップのログで、出力上限、JSON不正、対応範囲内では実装不可、置換不一致などを区別する。過去の一括エラーから詳細は判別できない。失敗時にPRは作られず、承認済みの同じ依頼を自動再実行しない。

## 自己レビュー

Actionsは起動時の同じコミットを全ジョブで使う。生成とレビューにはAGENTS.mdと選択した元ソースを渡す。変更後のコードに存在する引用付きの指摘を受けた場合のみ、元ソースに対する最終差分を1回再生成する。指摘が残ればPRを作らない。通信失敗や不正な応答では再試行しない。追加の推論も会話と同じ予算を消費する。

検証・公開時は候補のSHA-256と最終レビュー結果を照合する。Actionsの成果物に改善案のレビュー記録を1日保存する。PRにはレビュー回数と架空の入力・期待動作を載せる。提案されたケースの実モデル評価は別途行う。

ローカルCodexでは[AGENTS.md](../AGENTS.md)の手順に従い、同じセッションで差分を見直す。追加のAPIキーは不要。
