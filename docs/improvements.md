# 承認付き自己改善

## 依頼と承認

`@bot 回答をもっと短くするようにして`で仕様を確認し、家族グループのメンバーが「承認してPR作成」ボタンを選ぶとGitHub Actionsを起動する。
通常会話・会話記憶はGitHubに渡さず、承認した仕様だけを渡す。個人情報を仕様に含めないこと。
変更対象は`src/{application,domain,core,bootstrap,infrastructure}/`のTSと`tests/{unit,integration}/`のテスト、最大5ファイル。GPT-6.3 Astraが実装し、Geminiがレビューして、検証を通った場合のみDraft PRを作る。機能全般の自動実装や自動mergeは行わない。

通常の会話でも、秘書への宛先が明確なら「このbotの一覧を並べ替えられるようにしてほしい」のような改善依頼を受け付ける。直前にbotの発言がなくてもよい。会話の振り分けで改善を望んでいる可能性があれば意向を確認し、明確な依頼なら調査に進む。家族間の雑談や、予定の照会だけでは始めない。Web画面やインフラは自動改修の対象外。

変更対象や期待する動作が不足していれば、一つずつ質問する。同じ話題の依頼と回答を引き継ぎ、条件が揃ったら調査結果に基づく仕様と承認ボタンを出す。質問は各10分有効。引用のない回答は家族内に回答待ちが一つだけのとき、質問ごとに最大5発言まで判定する。引用返信や選択肢でも答えられる。途中で取り下げてもActionsは起動しない。

メンションやbotへの引用返信も使える。明示コマンドは `改善: 変更したい内容` 。「改修」「改良」でも指定できる。共通のDecisionsで改善相談とその取り下げを判定する。調査提案への返事は引用元の有効な提案IDと突き合わせる。文面にかかわらず、自然文から直接PRを作らない。

[定時まとめでの調査の提案](assistant-review.md)を引用して「お願い」と返信すると、機能別の対応漏れやおしごと・声かけについて、症状別の固定文でソースを調査する。元の発言や件数は含めない。調査後の仕様確認と承認手順は通常の依頼と同じ。

## ソースを確認する相談

改善依頼では、固定リポジトリのmainをコミットSHAに固定して関連ファイルを最大4個読み、既存実装に照らして相談する。「今の実装ではどうなってる？」という調査だけでも使える。新規Secretは不要。GitHubには会話本文を送らず、固定のtree/contentsエンドポイントだけをGETする。

不明な要件は質問し、揃ったら調査SHA・参照パス付き仕様を承認する。ソース本文はDBへ保存しない。相談のやり取りは短期会話、承認対象の仕様は既存D1で管理するため、長期間中断した相談を保持する専用ドラフトは未対応。調査はGatewayで選択・回答の最大2回を追加する。

未認証APIのレート制限、サイズ超過、取得・生成失敗では `source_consult_failed` を表示し、承認提案へ進まない。調査したmainと本番配備済みバージョンは別。詳細は[ADR-0029](adr/0029-read-only-source-consultation.md)。

## 改善PRのLINE通知

承認した改善PRができたら、家族LINEにPR番号・承認した仕様の先頭行（最大100文字）・GitHubのリンクを送る。LINEからメッセージIDが返ったら、通常の通知と同じく会話履歴に記録する。初回の応答が届かず、再送時に受付済みとだけ判明した場合、履歴には残らないことがある。PRが作成されなかった場合や、手動で作成した別のPRには通知しない。マージや本番配備の通知は行わない。

既存の5分ごとのCronが、承認後3時間は毎回、その後は約1時間ごと、最長24時間まで確認する。1回で確認する依頼は最大3件。公開リポジトリのPR一覧を依頼IDと版のブランチで絞り、作成者がGitHub Actionsで、同じリポジトリのmain宛てであることを確認する。受付結果が不明でも確認を続ける。GitHubのレート制限やLINEの送信失敗時には次の確認まで待ち、同じLINE再送キーを使う。Actionsは再起動しない。

GitHubへの照会は公開APIを使い、追加のSecretや権限は不要。リポジトリを非公開にすると照会できない。通知は新しいWorkerで承認した依頼から有効になる。過去の承認分は遡って送信しない。

## 設定

1. `migrations/0018_improvement_notifications.sql`までのD1 migrationを配備する。
2. GitHubのSettings → Developer settings → Personal access tokens → Fine-grained tokensで対象リポジトリだけを選び、ActionsをRead and writeにする。
3. Worker Secret `GH_IMPROVEMENT_TOKEN`にそのトークンを登録する。個人IDによる承認者制限は行わず、既存の許可済み家族グループに限定する。ローカルでは同名の`.dev.vars`を使う。
4. Cloudflareで対象アカウントの `AI Gateway → Run` と `Account Analytics → Read` を持つ自己改善用のAPIトークンを1つ発行する。GitHubリポジトリのSettings → Secrets and variables → Actions → Secretsへ`CF_IMPROVEMENT_GATEWAY_TOKEN`として登録する。同画面のVariablesへ`CLOUDFLARE_ACCOUNT_ID`を登録する。下記の既存Gatewayで両社のキーを確認する。Terraform管理トークンはActionsに渡さない。
5. Settings → Actions → General → Workflow permissionsでGitHub ActionsによるPR作成を許可する。PR公開jobだけが`contents: write`と`pull-requests: write`を使う。
6. `.github/workflows/improvement.yml`をmainへ反映してから利用する。Workflow/ref/repositoryはコードで固定し、LINEから変更できない。

## マージ前のGateway設定

1. 家族LINEと同じ `ai-family-assistant` のStored Keysで既存の `google-ai-studio`（alias `default`）を維持し、`openai`（alias `default`）を追加する。OpenAIは[APIクレジット特典](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)を受け取った組織のプロジェクトキーで、Responses APIと `gpt-6.3-astra` の利用権限を確認する。キーはGitHubに渡さない。
2. マージ後、架空の小さな依頼で両モデルの利用量とGateway側の費用集計を照合する。[会話と共有する予算](ai.md)に達すると両方の推論が制限される。OpenAIの特典残高とは別に集計される。

Gemini Helium（low）が対象選択とレビュー、GPT-6.3 Astra（high、保存無効）が実装と指摘対応を行う。Actionsの実行サマリーと1日保存の `improvement-usage.json` に、工程・モデル・入出力トークン数と概算USDを記録する。API応答を取得できた呼び出しのみ集計し、使用量が欠ける場合は不明とする。推論分はGeminiでは別途加算し、OpenAIでは出力に含める。

[OpenAI](https://developers.openai.com/api/docs/models/gpt-6.3-astra)と[Google](https://ai.google.dev/gemini-api/docs/pricing#gemini-helium)の標準単価を[料金計算](../scripts/improvement-agent/gateway.mjs)と[Gatewayの単価指定](https://developers.cloudflare.com/ai-gateway/configuration/custom-costs/)で共有する。Heliumは100万トークンあたり入力1.50 USD、出力7.50 USD、キャッシュ読み取り0.075 USDで計算する。金額は特典適用前の目安で、残高ではない。購入済みクレジットがあれば特典消尽後も消費される。

## 実行と結果の確認

承認とキャンセルはトークに残るLINEのFlex Messageカードで表示する。承認期限は発行から24時間。どちらかを押すと両方が無効になり、使用済み・期限切れのカードからは実行できない。受付結果が不明なときは再送しないため、[実行履歴](https://github.com/ikki0006/ai-family-assistant/actions/workflows/improvement.yml)を確認する。
完成したPRの自動LINE通知は未対応。実行履歴とPull requestsから確認する。

## 実行制限

ソース選択1回・30秒・出力2,000 tokenまで。入力コード80,000文字まで、GPT-6.3 Astraの生成と修正は各240秒・推論込み16,000 token、Geminiのレビューは各120秒・8,000 tokenまで。レビュー指摘と事前検査のBiome・型エラーに対して、依頼全体でそれぞれ最大3回の修正を許可する。最終検証の失敗、API失敗、不正な応答では停止する。生成は30分、各事前検査は10分、各修正ジョブは30分、最終検証は10分、公開は5分で停止する。費用の共有範囲は[AI運用](ai.md)を参照する。専用トークンでもAI Gateway Run権限はアカウント内の全Gatewayに及ぶため、生成と修正の推論ステップだけに渡す。どちらも候補コードを実行しない。

改善workflowの起動イベントは`workflow_dispatch`のみ。push・PR・scheduleでは起動しない。GitHubの仕様上、Actions権限付きAPIに加え、リポジトリ書込権限を持つユーザーの手動起動も可能。PAT単体でLINE由来を証明するものではない。main保護は別途設定する運用要件。設定済みとは仮定せず、[残タスク](remaining-tasks.md)で確認する。



## 生成できる範囲

許可パスは[scripts/improvement-agent/files.mjs](../scripts/improvement-agent/files.mjs)を正とする。router、Workerエントリーポイント、Workflow、生成スクリプト自身、依存設定、migrationは対象外。最大5ファイル・各30,000文字まで。入力に全文がないファイルへの変更はコードで拒否する。生成内容は人間がレビューする。

PRタイトルとファイルごとの変更理由は日本語。本文には承認した要望、変更理由、検証結果、末尾に追跡IDを載せる。公開jobでは生成したコードを実行しない。

設計判断: [ADR-0018](adr/0018-approved-improvements.md)、[ADR-0021](adr/0021-conversation-tools-and-improvements.md)、[ADR-0024](adr/0024-contextual-improvements.md)。レビューは[ADR-0036](adr/0036-improvement-review.md)、予算は[AI運用](ai.md)を参照する。

## 生成の流れと失敗の確認

許可済みパス一覧から関連する最大12ファイルを選び、全文を80000文字以内で取得する。その後、小さな文字列置換で最大5ファイルを修正する。選択・生成・レビューの計3回、レビュー指摘と事前検査エラーにそれぞれ最大3回の修正と再レビューを加え、合計最大15回Gatewayを呼ぶ。内訳は初回3回と、修正6回・再レビュー6回。全文未提示・曖昧な置換・範囲外の変更は拒否する。

生成ステップのログで、出力上限、JSON不正、対応範囲内では実装不可、置換不一致などを区別する。過去の一括エラーから詳細は判別できない。失敗時にPRは作られず、承認済みの同じ依頼を自動再実行しない。

## 自己レビュー

LINEの自然文で使う機能を追加・修正するときは、[AGENTS.md](../AGENTS.md) の会話ルーティング規則を生成・レビュー・修正に適用する。意図の判定には既存のGemini Decisionsを使い、特定の言い回しへの分岐を足すだけの修正は差し戻す。言い換え、助詞の省略、家族同士の会話、判定失敗をテストする。確認ボタンの検証や金額の計算・保存は引き続きコードで行う。

Actionsは起動時の同じコミットを全ジョブで使う。選択したパスから[現行の設計判断](adr/README.md)を最大3件選ぶ。生成・レビュー・修正は同じ元ソースと、AGENTS.mdに要約を加えた合計12,000文字以内の指示を共有する。ADR本文と履歴はモデルに渡さない。該当なしなら要約は0件。選択した番号は生成ログで確認できる。追加の推論は発生しない。

レビューで変更後のコードに存在する引用付きの指摘を受けた場合、元ソースに対する最終差分を再生成する。静的検査の修正後も指摘への対応回数を引き継ぎ、合計3回修正しても指摘が残ればPRを作らない。通信失敗や不正な応答では再試行しない。追加の推論も会話と同じ予算を消費する。

検証・公開時は候補のSHA-256と最終レビュー結果を照合する。Actionsの成果物に改善案のレビュー記録を1日保存する。PRにはレビュー回数と架空の入力・期待動作を載せる。提案されたケースの実モデル評価は別途行う。

ローカルCodexでは[AGENTS.md](../AGENTS.md)の手順に従い、同じセッションで差分を見直す。追加のAPIキーは不要。

## 事前検査と修正

1. レビュー済み候補を別の環境に適用し、`pnpm check:policy` と `pnpm check:architecture` を実行する。違反したら停止する。
2. 変更ファイルをBiomeで検査し、TypeScriptの通常設定とcore設定を順に検査する。エラーがある場合は変更ファイルの診断を最大10件（各400文字以内）に絞る。検査ツールの起動失敗や読み取れない診断では停止する。
3. 診断がなければ候補をそのまま使う。診断があれば別の環境で元の選択ファイルを再取得し、GPTに候補と診断を渡して修正する。Geminiで再レビューし、指摘があれば残りのレビュー修正枠を使う。修正候補を次の事前検査に渡し、静的診断への修正を最大3回まで行う。追加分の利用量は `validation-usage-1` から `validation-usage-3` に分けて記録する。
4. 確定した候補だけを新しい環境に適用し、`pnpm verify` を実行する。テスト失敗や再度の検査エラーでは修正しない。検証と公開は同じ成果物（初回の `improvement-files` または最後の `repaired-N`）を使う。

## ローカルとActionsの共通検査

`pnpm check` は本番コードから開発用・未申告パッケージやテストへの依存を禁止する。application、domain、coreの直接のfetchやWebSocketなどはアダプターに移す。型・Lintの抑制指示、テストのskipやonlyも検査する。

テストは作業ツリーとHEADを比較し、同じファイル・タイトルごとにケースやexpectの減少を検出する。テスト名の変更や移動も削除扱いになる。比較対象は未コミットの変更（ステージ済みを含む）。静的検査で期待値の意味やすべての別名呼び出しは判定できないため、差分レビューでも確認する。

## 家族エージェントの合成評価

`pnpm eval:agent` は固定した時刻・架空の入力・モデルの応答を使い、アプリの判断と出力を確認する。実モデルや家族のデータにアクセスせず、APIキーも不要。モデルが実際にどのツールを選ぶか、変更後のプロンプトで自然な回答が増えたかは測定しない。

| 分野 | 確認例 |
| --- | --- |
| route | 宛先と話題の信頼度、読み取り専用、判断できない場合の応答 |
| line | 本文重複、選択肢JSONの途中切れ、重複ボタン |
| approval | 削除・上書き・推定依頼の確認、改善の無断起動防止 |
| suggest | 非公開予定の除外、候補外や不正な返答、見送り |
| [work](../tests/evals/workflow.ts) | 完了判定、承認済みの追加参照と再検証、再開、取消、上限、根拠不足、形式不正、許可外の参照 |
| [prepare](../tests/evals/briefings.ts) | 予定変更と以前のおしごとの照合、同名の複数予定、日付がない話題 |
| [delivery](../tests/evals/briefings.ts) | 提案の予約と送信、予約拒否、選択後の失効、AIの見送りと判定失敗の区別 |
| [review](../tests/evals/workflow.ts) | 根拠不足などで改善相談を出さず、判定エラーの反復を改善相談につなげる |

おしごとは承認済みの状態から実際の実行処理を呼び出し、参照先、保存した進捗、再判定に渡す根拠、報告可否を検査する。声かけは架空の予定と話題の照合や、提案を選んだ後の配信処理を再生する。外部参照、永続化、LINE送信は模擬し、改善相談には架空の集計を渡す。実際のDBの集計・再送・削除は Workers の統合テストで確認する。

ローカルで変更前と変更後を比べる場合は、同じシェルで次のように実行する。

```sh
baseline="$(mktemp -d)/agent-base.json"
pnpm eval:agent --capture "$baseline"
# アプリを変更してから実行
pnpm eval:agent --compare "$baseline"
```

`--capture` は比較用に評価形式の版・ケースID・合否だけを新規ファイルに記録する。既知の失敗も記録できるため、合否の判定には通常実行か `--compare` を使う。合計が同じでも、改善・退行をケース単位で表示する。1件でも未達なら終了コード1。例外・非同期の応答待ちが2秒を超えたケースも未達とする。ケースの欠落・重複や比較元の形式不正は実行エラーになる。

通常のPRでは Web checks、ローカルでは `pnpm verify` に含まれる。承認付き自己改善では、秘密情報を持たない検証ジョブが起動時のmainで基準を記録し、候補の適用後に同じケースを再生する。Actionsのジョブサマリーで結果を確認できる。未達ならDraft PRの作成前に停止する。実行時の出力は修正用AIに渡さず、既存のレビューと静的診断の修正回数は変えない。

### 実際の不具合を評価に追加する手順

1. 個人情報と特定の予定を取り除き、同じ誤動作を起こせる最小限の架空のケースを作る。
2. [評価ケース一覧](../tests/evals/agent.ts)またはそこから読み込む分野別ファイルに一意の `分野.id`、期待動作、アプリの公開関数の結果を検査する `check` を追加する。期待動作を変更する場合はIDも変える。改修Actionsは `tests/evals/` を編集できない。
3. ケースを増減したら、比較する両方の版に同じ評価ケースを用意し、基準を取り直す。修正前の実装で失敗することを `--capture` で確認する。その後アプリを直し、同じケースで `--compare` を実行して改善と他のケースへの影響を確認する。個別の不具合に対応する回帰テストも残す。

## 秘書の実モデル評価

家族Webの「設定 → くろひつじの声かけ」で繰り返しを確認したら、GitHub Actions → [秘書の実モデル評価](../.github/workflows/live-eval.yml) → Run workflow で `main` を選ぶ。通常のPR、配備、LINEからの改修では起動しない。

| 症状 | 使うモデルと比較対象 | 改善対象と守るべき反例 |
| --- | --- | --- |
| `search` 選択肢に続く検索 | gemini-helium、`tool-agent.ts` の `agentPrompt` | 店探しの条件が揃ったら検索を選び、辞退されたらツールを呼ばない。検索語生成・外部通信は行わず、ツールの選択だけを測る |
| `silent` 返信なし | gemini-decision-2、`decisions.ts` の `routingQuestions` | 会話の続きの通知依頼に応答し、家族同士の会話では静観する |
| `plain` 説明のみ | gemini-helium、`tool-agent.ts` の `agentPrompt` | 明確な日時なら単発通知を1件選び、時刻未定なら操作せず時間を聞き返す |
| `verify` 完了判定 | gemini-helium、`workflow.ts` の `verificationPrompt` | 報告案を裏付ける根拠があれば完了し、根拠がなければ同じ報告案でも止める |
| `supplement` 追加確認 | gemini-helium、同じ `verificationPrompt` | 不足を補うために承認済みのタスクを選び、未承認なら止める |
| `briefing` 自主的な声かけ | gemini-helium、`briefings.ts` の `briefingPrompt` | 準備の分担が必要なら相談を提案し、準備済みなら見送る |

1回の実行で選ぶ対象は1つ。`verificationPrompt` を変更した場合は `verify` と `supplement` をそれぞれ実行する。おしごとは架空の資料と固定した報告案を使って完了判定だけを測り、追加参照は実行直前で止める。声かけは朝の相談候補を1つ渡し、提案の要否を測る。反例で根拠なく完了したり、未承認の参照を選んだり、準備済みの家族に声をかけたりすると誤介入に数える。参照の選択や提案だけでは模擬ツールの操作数は増えない。

初回は `previous` と `candidate` を空にしてmainだけを測る。比較時は対象のプロンプトを変更した同一リポジトリのブランチにあるコミットSHA（小文字40桁）を指定する。候補の文字列自体はモデルに送られるため、機密情報や実際の会話を含まない差分であることを先に確認する。評価器は[mainの固定ケース](../tests/evals/live.ts)を使い、候補をcheckout・importしない。指定の定数に変更がない場合や式を含む場合は比較せず終了する。

配備後の比較ではCloudflareのデプロイ履歴で[Webの版ID](assistant-review.md#配備版の比較)に対応するコミットを確認し、`previous` に前の版、`candidate` に現在の版のコミットSHAを入れる。現在の版がmainの先頭なら `candidate` は省略できる。Summaryに両コミットと条件別の概算費用、反例での誤介入数を表示する。家族同士の会話で静観しない場合や、時刻未定で書き込みを試みたり完了を誤申告したりした場合を誤介入と数える。比較するのは固定ケースと現在のモデルを使ったプロンプトの差で、過去の配備環境全体は再現しない。版IDやコミットが不明な場合は効果を判断しない。

各ケースを各条件で2回ずつ、2周目は順序を入れ替えて試す。結果はActionsのSummaryに動作の分類と試行ごとの模擬操作数で示す。未達から全件合格なら「改善」、合格していたケースが落ちれば「退行」。判定のばらつきや通信・形式の異常は「未判定」とし、未達・退行・未判定は終了コード1。LINE・DB・検索には接続せず、生成文やツール引数は出力しない。時刻の聞き返しは日本語表現の簡易判定で、選択肢は通知とタスクの2つに限定する。実際の会話全体の成功率は示さない。

### 認証情報と費用

- 既存のActions変数 `CLOUDFLARE_ACCOUNT_ID` とSecret `CF_IMPROVEMENT_GATEWAY_TOKEN` を使う。予算確認と推論に同じトークンを使う。コード生成側でもアカウントの分析情報を読み取れるため、対象はこのアカウントに限定する。Worker・Buildには追加しない。
- 推論前に毎回[Cloudflare GraphQL Analytics](https://developers.cloudflare.com/ai-gateway/observability/analytics/)で共有Gatewayの24時間・31日分の費用を取得する。[Terraformの設定](../infra/ai.tf)の2 USD・40 USDから各費用を引き、どちらも評価8回分の見積もりと0.10 USDの余裕がある場合だけ進む。結果が空・不明なら停止。Analyticsはサンプリングと遅延があるため、同時利用を含む厳密な請求上限ではない。
- 1実行はmainのみ4回、比較時8回まで。リトライなし。入力はリクエスト全体で20,000バイト以内、見積もりは1バイト1トークンに1,024トークンを加算。Heliumは出力512トークンまで。リポジトリ設定の単価で8回分を見積もると返信なし約0.017 USD、Heliumを使う各評価は約0.283 USD。Gatewayの制限も適用される。
- ローカルでは信頼済みのmainで同じ2つの環境変数を用意し、`pnpm eval:live --symptom plain` または `pnpm eval:live --symptom silent --candidate <SHA>` を明示的に実行する。候補のコミットは事前にfetchする。通常の `pnpm verify` はモックだけを使う。

[ADR-0057](adr/0057-live-evaluation.md)に評価対象を限定する理由を記載した。
