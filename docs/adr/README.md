# Architecture Decision Records

ADRは「なぜそう決めたか」を残す履歴。現在の構成は[アーキテクチャ](../architecture.md)、起動・開発は[README](../../README.md)、操作・運用は[docs索引](../README.md)、詳細な記憶処理は[記憶仕様](../memory.md)を参照する。
Acceptedは設計の採用を示し、本番配備の完了は意味しない。配備状況は[残タスク](../remaining-tasks.md)で管理する。

## 現在の判断を探す

変更パスを重要な順に指定する。例として `pnpm adr:context src/application/agent/line-tools.ts` は関係する要約を最大3件表示する。パス内の語を / . - で区切って照合し、同じパスでは表の上から優先する。該当しない場合や理由が必要な場合は下の履歴から関連する項目だけを確認する。

この表はActionsとローカルで共有する。現行の判断だけを1件180文字以内で記載し、部分更新では有効な部分と後続を明示する。全件の登録は不要。失効した項目は表から外す。

| ADR | パスの語 | 現行ルール |
| --- | --- | --- |
| [0081](0081-conversation-turn.md) | accept-turn conversation-turn route-conversation run-agent verified-reply | 用件と参照先は受付で確定。履歴検索で権限を変えず、照会と変更案は共通の実行処理に渡す。 |
| [0080](0080-candidate-evaluation.md) | candidate run-harness conversation live-eval | マージ前の実モデル評価はmainから手動で行い、候補のアプリだけを隔離する。 |
| [0079](0079-release-source-index.md) | source-repository build-worker | 配備版のソース一覧とコミットをビルド時に固定し、許可した本文だけ取得する。 |
| [0078](0078-conversation-evidence.md) | answer-with-search turn-reviews scenario-rubric | 家族内の参照を維持する。検索拒否は発言に結び、根拠は送達・取得元・対象を照合する。 |
| [0077](0077-conversation-reads.md) | route-conversation routing-context continuation accept-turn conversation-turn run-agent gemini-decisions | 返信には共通の家族向け参照ツールを渡す。前の取得元は根拠の照合に使う。変更と外部送信は別に検証する。 |
| [0075](0075-public-comparison.md) | answer-with-search spending-advice | 未分類の比較を明示した調査だけ検証済み公開店名を1件ずつ2件まで。毎回枠と出典を確認する。 |
| [0074](0074-full-scenarios.md) | live-budget scenario | 手動の通し評価のみ32推論。共有予算を毎回照合し、途中打ち切りを成功に含めない。 |
| [0072](0072-delivered-order.md) | reply-targets delivered-order review-month | 送達した順番を保ち、現在の対象・期間を再照合する。 |
| [0073](0073-card-references.md) | spending assets line-finance | 家族内のカードIDと月ごとに照合し、複数枚の取り違えを防ぐ。 |
| [0067](0067-sent-replies.md) | sent-replies family-conversation-agent | 家族LINEへ送った返信・まとめは本文を履歴に残す。最新の金額・予定は再照会し、以前の発言を承認に使わない。 |
| [0069](0069-family-rules.md) | memory-rules memory-rule period spending | 休止期間と費目の設定は明示依頼と本人承認後に長期記憶に結ぶ。推定では適用せず、根拠削除で外す。 |
| [0068](0068-reply-targets.md) | reply-targets accept-turn | 送達済みの回答と検証済みの参照先を結ぶ。続きでは最新の値を照会し、操作を再実行しない。 |
| [0066](0066-automatic-improvements.md) | automatic-improvement investigation turn-reviews | 自動改善は許可した家族の反復した対応漏れに限定し、固定仕様でDraft PRまで。自由記述は個別承認を維持する。 |
| [0065](0065-routing-errors.md) | accept-turn decisions conversation-turn | 宛先判定失敗時は通常の回答や操作に進まず、家族LINEに失敗箇所と確認コードを返す。正常な静観とは区別する。 |
| [0064](0064-inference-retry.md) | inference-retry gemini decisions | 予算付きGatewayの一時エラーだけを家族LINEのテキスト応答内で再試行。宛先判定と生成で回数を共有し、ツールやイベント全体を再実行しない。 |
| [0062](0062-line-finance.md) | line-finance line-input statement card | LINEの添付を自動判定。CSVは端末またはWorker内で解析。画像・PDFはGatewayで読み取り、口座データはモデルに渡さない。家計の更新は送信者の確認と版照合を必須にする。 |
| [0061](0061-web-data.md) | web-data web-contract | WebApiは通信アダプター、WebDataはWebのdomain/api.tsだけで型として参照する。公開JSONと入力スキーマを型検査する。 |
| [0060](0060-secretary.md) | workflow jobs proactive briefings | 完了条件付きのおしごとは承認した範囲で最大3回補足する。自発提案への反応と実行承認を分離する。 |
| [0059](0059-conditional-read.md) | workflow jobs research | 承認済みの候補から途中の結果に応じて1種類まで参照する。 |
| [0058](0058-family-tools.md) | mcp workflow lists documents | リストと資料を家族MCPに公開し、対象の版を共有処理で再検証する。 |
| [0057](0057-live-evaluation.md) | live-eval live-budget | 実モデル評価はmainから手動起動する。プロンプト比較は文字列だけを取り込み、共有予算内で架空の会話と模擬ツールを使う。 |
| [0056](0056-assistant-review.md) | turn-reviews review-requests reminder-reviews | 振り返りは元発言と同時に消す。単発通知の未対応は既存の声かけで確認し、実行結果不明時は再実行しない。再確認後の登録にはLINEの承認を求める。 |
| [0055](0055-family-assets.md) | assets | 家族の口座はWebとMCPで共有。LINEの入力は0062参照。送信済み返信の扱いは0067参照。 |
| [0063](0063-public-checks.md) | public-checks refresh weather garbage | 登録した公開情報だけを期限付きで更新。定時配信と分離し、版・有効期限・設定を再検査する。 |
| [0054](0054-family-briefings.md) | proactive briefings | 自発通知は家族DOで根拠と配信枠を最終確認し、送信結果不明時も再送しない。AIは候補選択のみ。反応を実行承認に使わない。 |
| [0053](0053-calendar-controls.md) | calendar accounts | Webは連携・権限設定のみ。予定名まで共有し編集を許可したカレンダーだけ、依頼者の確認と版照合を経てLINEから操作する。 |
| [0052](0052-family-profile-selection.md) | calendar accounts web profile profiles | 家族用Webで未連携の自分を選ぶ。初回の候補は明示確認し、同名または未登録なら家族LINEのコードを使う。 |
| [0051](0051-personal-calendar.md) | calendar accounts web | 家族LINEには共有範囲だけを渡す。本人の登録は0052、カレンダーの操作権限は0053で更新。 |
| [0050](0050-family-calendar.md) | calendar | Google 家族カレンダーは許可グループの LINE でのみ参照する。送信済み返信の扱いは0067参照。 |
| [0031](0031-private-balance-mcp.md) | balance balances mcp | 個人残高は記憶・LINE用モデルへ渡さない。家族LINEへの共有は0055参照。 |
| [0032](0032-schedule-mcp.md) | mcp schedule schedules tasks reminders | 家族の予定はLINEとMCPで共有する。資産の統合は0055参照。LINEの本人性をMCPから推定しない。 |
| [0038](0038-context-and-approval.md) | conversation context thread decisions approval | 話題の確定前に不足する原文を検索し再判定する。自発参加からの操作は具体的な提案への承認が必要。 |
| [0037](0037-thread-retention.md) | thread threads conversation memory session | 原文30日、話題要約180日。回答中の履歴ツール使用後は参照のみ。話題の削除はLINEの確認と版照合を必須とする。 |
| [0035](0035-family-turns.md) | conversation decisions decision confirmation participation quick reply-choices pending thread application-agent tool-agent secretary identity | 話題別会話を標準とする。同じ許可グループで共有操作の確認を引き継げる。タスク完了とプロフィール変更は本人のみ。初回確定は0052参照。LINEの削除・上書きは別途確認する。 |
| [0034](0034-line-tool-calling.md) | application-agent tools tool confirmation registry | ツール実行前に今回の対象と版を検証する。承認操作はモデルに任せない。参加条件は0035に従う。 |
| [0033](0033-conversation-threads.md) | thread conversation decisions decision | 話題ごとに履歴を分離し、予定は必要なときに参照する。試験フラグは0035で廃止済み。 |
| [0022](0022-family-profiles.md) | profiles profile | プロフィールの初回確定は0052参照。通常の履歴リセットと明示的な削除を区別する。 |
| [0026](0026-photo-understanding.md) | photos photo image | 写真の内容を永続化しない。 |
| [0019](0019-background-memory.md) | memory session summarize | 回答は記憶整理の完了に依存させない。長期記憶にはユーザー発言の根拠を必要とする。 |
| [0029](0029-read-only-source-consultation.md) | consult-source source-repository | 改善相談のソース調査は対象を固定し、読み取り専用とする。 |
| [0024](0024-contextual-improvements.md) | improvement improvements | 文脈から改善案を具体化し、承認した仕様だけを送る。生成対象は許可済みソースから選ぶ。 |
| [0036](0036-improvement-review.md) | improvement improvements | 承認後は生成とレビューを分け、修正回数を制限する。未解決の指摘があれば公開しない。会話と同じGateway予算を使う。 |
| [0018](0018-approved-improvements.md) | improvement improvements | 承認からDraft PRまでを対象とし、生成コードの検証と公開権限を分離する。 |
| [0028](0028-assigned-recurring-tasks.md) | tasks reminders recurring | 担当者と周期の条件を区別し、未完了タスクを扱う。 |
| [0020](0020-calendar-reminders.md) | reminder reminders recurrence | 通知の暦指定と間隔指定を区別する。 |
| [0025](0025-family-lists.md) | lists | 共有リストは通知と独立して管理する。 |
| [0027](0027-links-and-followups.md) | links link page url | URL参照と会話の続きでは宛先を確認する。家族間の引き継ぎは0035を優先する。 |
| [0017](0017-tavily-search.md) | search tavily | 外部検索は必要な場合だけ行う。 |
| [0012](0012-workers-ai-budget.md) | ai gemini generator prompts gateway | 全推論で予算制限付きの共通AI Gatewayを経由する。 |
| [0009](0009-group-only-access.md) | line webhook | 許可された家族グループだけを処理対象とする。 |
| [0013](0013-shared-core.md) | core | coreは他の層や外部パッケージに依存しない。 |
| [0005](0005-small-application-boundaries.md) | bootstrap ports | アプリケーションを実行環境から分離し、具象実装はbootstrapで配線する。 |
| [0041](0041-access-sync.md) | terraform access sync | 手動applyでAccessの認証設定をWorkerへ同期。MCPとWebの許可メールとAUDは分離。 |
| [0045](0045-saved-revisions.md) | revisions documents spaces workflow | 同じ家族が保存した資料だけ別の話題から改訂可能。資料・版・親・保存先をLINEで承認し、公開前にも照合する。 |
| [0046](0046-watch-approval.md) | research documents watches | 定期調査の追記はLINEで開始版・条件・期間を承認する。他の改訂で停止し、旧版の復元には別途承認を求める。 |
| [0047](0047-generation-retry.md) | generation claims queue | 通常会話は家族DOで原文確認後にD1でイベントを確保。未確保と確認できたRPC失敗だけ1回再試行する。 |
| [0048](0048-web-topics.md) | topics web spaces | Web許可ユーザーに対象グループの話題と発言を公開。話題の参照には専用の乱数を使う。 |
| [0049](0049-space-relations.md) | spaces library research jobs | テーマ別の関連は依頼・資料から導く。自然失効後は保存済み資料に紐づく最小の実行記録だけ残す。明示削除は派生版にも反映。 |
| [0044](0044-report-storage.md) | report documents revisions spaces | 家族DOで実行結果と配信済みの版を分離する。未分類の資料は元の削除に連動し、保存済みの版は自然失効後も保持する。 |
| [0042](0042-research-jobs.md) | research jobs | 家族DO内で話題と予約調査を管理する。LINEで承認し、稼働中の話題要約を保持する。 |
| [0043](0043-family-agent.md) | workflow mcp | 家族MCPで仕事・話題を共有。条件付き参照は0059を参照。承認した計画を保存し、回答や指定日時で再開する。 |
| [0040](0040-web-reminders.md) | web app presentation reminders | 家族用WebのAccessをMCPと分離。ブラウザからサーバーへの依存はRPCの公開型のみ。 |
| [0039](0039-terraform-dispatch.md) | infra terraform dispatch | Terraformの本番操作はローカルとmainからの手動Actionsで行い、R2のstateを共有する。 |
| [0008](0008-workers-builds-and-provisioned-resources.md) | infra terraform wrangler | Terraformの管理範囲とWorkers Buildsによる配備を分ける。 |
| [0002](0002-development-tooling.md) | package pnpm biome vitest | pnpmで依存関係を管理し、静的検査とテストで変更を検証する。 |

## 判断の履歴

番号・ファイル名は参照を壊さないため変更しない。一部の判断だけ更新されたADRは、残る判断も併記する。

| ADR | 判断 | 状態・後続 |
| --- | --- | --- |
| [0001](0001-clean-architecture.md) | 当初のdomain層を含む構成 | 0005で置換 |
| [0002](0002-development-tooling.md) | pnpm・Biome・テスト基盤 | 採用 |
| [0003](0003-terraform-ownership.md) | Terraformの管理範囲 | 0007→0008で更新 |
| [0004](0004-memory-and-privacy-boundaries.md) | 記憶と個人情報の境界 | 採用。保存・削除の具体化は0014→0019 |
| [0005](0005-small-application-boundaries.md) | 小さなアプリのレイヤー | 採用。通知domainは0015で追加 |
| [0006](0006-line-connection-check.md) | LINE疎通確認 | 疎通手順。許可条件は0009、応答条件は0015で更新 |
| [0007](0007-manual-app-deployment.md) | 手動起動の配備 | 0008で置換 |
| [0008](0008-workers-builds-and-provisioned-resources.md) | Workers BuildsとTerraform | Terraformの手動実行を0039で拡張 |
| [0009](0009-group-only-access.md) | 家族グループ限定 | 採用 |
| [0010](0010-stateless-fugu-replies.md) | Fugu・Queue・Reply/Push | Queueと配信方式は継続。モデルは0016、会話は0014→0019へ |
| [0011](0011-garbage-reminders.md) | D1の収集設定とPush | 採用 |
| [0012](0012-workers-ai-budget.md) | Gatewayと推論予算 | 予算は継続。モデル・課金経路は0016へ |
| [0013](0013-shared-core.md) | 層に依存しないcore | 採用 |
| [0014](0014-conversation-sessions.md) | Sessionsの短期履歴 | 保存基盤は継続。要約タイミング・長期記憶・削除範囲は0019へ |
| [0015](0015-line-reminders.md) | LINE通知管理と5分Cron | 周期は0020、参照は0021で更新 |
| [0016](0016-gemini-flash.md) | GeminiをBYOKで呼ぶ | 接続方式は継続。現行モデルは[AI運用](../ai.md)を参照 |
| [0017](0017-tavily-search.md) | 必要時だけTavily検索 | 採用 |
| [0018](0018-approved-improvements.md) | 承認した改善をDraft PRにする | 隔離・承認は継続。受付は0021・0024、レビューは0036へ |
| [0019](0019-background-memory.md) | 非同期整理・長期記憶・一覧 | 採用 |
| [0020](0020-calendar-reminders.md) | 月次・年次・間隔指定 | 採用 |
| [0021](0021-conversation-tools-and-improvements.md) | 必要時の予定参照・自然文の改善受付 | 採用 |
| [0022](0022-family-profiles.md) | 自動失効しない本人確認付きプロフィール | 採用 |
| [0023](0023-quick-replies.md) | 質問と改善承認のクイックリプライ | 共有操作の回答者は0035で更新 |
| [0024](0024-contextual-improvements.md) | 文脈からの改善提案と生成ソース選択 | 生成後のレビューは0036で更新 |
| [0025](0025-family-lists.md) | 通知と独立した共有リスト | 採用 |
| [0026](0026-photo-understanding.md) | 写真の自動読み取りと非永続化 | 採用 |
| [0027](0027-links-and-followups.md) | URL参照と通常チャットでの質問への返答 | 話者制限は0035で更新 |
| [0028](0028-assigned-recurring-tasks.md) | 担当者別・周期別タスクと未完了の毎日通知 | 採用 |
| [0029](0029-read-only-source-consultation.md) | 改善相談の読み取り専用ソース調査 | 採用 |
| [0030](0030-complexity-and-dependency-maintenance.md) | 関数単位の複雑度制限と依存更新 | 採用 |
| [0031](0031-private-balance-mcp.md) | 個人残高の認証付きRemote MCP | 採用 |
| [0032](0032-schedule-mcp.md) | LINEとMCPでタスク・リマインダーを共有 | 採用 |
| [0033](0033-conversation-threads.md) | LINEの話題別会話と予定参照ツール | 話題分離は継続。0035で標準化 |
| [0034](0034-line-tool-calling.md) | LINEのツール選択と変更の検証 | 実行検証は継続。フラグと自発参加は0035で更新 |
| [0035](0035-family-turns.md) | 話題別会話の標準化と家族間の確認 | 採用 |
| [0036](0036-improvement-review.md) | 改修候補の自己レビュー | 採用 |
| [0037](0037-thread-retention.md) | 話題の要約・保存期間・会話検索 | 事前検索は0038で追加 |
| [0038](0038-context-and-approval.md) | 原文を使った話題の再判定と提案の承認 | 採用 |
| [0039](0039-terraform-dispatch.md) | Terraformの手動実行 | 採用 |
| [0040](0040-web-reminders.md) | 家族用Webと認証境界 | 採用。公開型の参照は0061で補足 |
| [0041](0041-access-sync.md) | AccessとWorkerの認証設定同期 | 採用 |
| [0042](0042-research-jobs.md) | 話題に紐づく予約調査の実行と保持 | 採用 |
| [0043](0043-family-agent.md) | 話題別の計画実行と家族MCP | 採用 |
| [0044](0044-report-storage.md) | 実行結果と資料の版の保存 | 採用 |
| [0045](0045-saved-revisions.md) | 保存済み資料の話題をまたぐ改訂 | 採用 |
| [0046](0046-watch-approval.md) | 定期調査の追記承認 | 採用 |
| [0047](0047-generation-retry.md) | 通常会話の再試行範囲 | 採用 |
| [0048](0048-web-topics.md) | 家族用Webでの話題の閲覧 | 採用 |
| [0049](0049-space-relations.md) | スペースと会話の寿命・関係 | 採用 |
| [0050](0050-family-calendar.md) | 家族カレンダーの参照境界 | 採用 |
| [0051](0051-personal-calendar.md) | 個人カレンダーと本人確認 | 一部0052・0053で更新 |
| [0052](0052-family-profile-selection.md) | Webでの家族プロフィール選択 | 採用 |
| [0053](0053-calendar-controls.md) | 個人予定の操作権限とLINE承認 | 採用 |
| [0054](0054-family-briefings.md) | 家族への声かけと反応の境界 | 採用 |
| [0055](0055-family-assets.md) | 家族の資産を既存のWebとMCPで共有 | 採用 |
| [0056](0056-assistant-review.md) | 秘書の対応漏れを短期の実行記録から検出する | 採用 |
| [0057](0057-live-evaluation.md) | 実モデル評価の手動起動と予算制御 | 採用 |
| [0058](0058-family-tools.md) | 家族MCPのリスト操作と資料改訂 | 採用 |
| [0059](0059-conditional-read.md) | 承認した工程の途中で参照先を選択 | 採用 |
| [0060](0060-secretary.md) | 秘書の自主行動と完了条件 | 採用 |
| [0061](0061-web-data.md) | 家族Webの公開データ型 | 採用 |
| [0062](0062-line-finance.md) | 家族LINEから家計を入力する | 採用 |
| [0063](0063-public-checks.md) | 公開情報の確認と配信の分離 | 採用 |
| [0064](0064-inference-retry.md) | 家族LINEの推論の再試行 | 採用 |
| [0066](0066-automatic-improvements.md) | 固定仕様による対応漏れの自動改善 | 採用 |
| [0067](0067-sent-replies.md) | 家族LINEに送信した回答を会話履歴に残す | 採用 |
| [0070](0070-verified-followup.md) | 本人への回答に続く読み取り | 0077で置換 |
| [0071](0071-recipient-scope.md) | 宛先による応答範囲 | 0077で置換 |
| [0069](0069-family-rules.md) | 家族が承認した休止期間と費目を記憶に結ぶ | 採用 |
| [0068](0068-reply-targets.md) | 配信した回答を読み取り対象に結ぶ | 採用 |
| [0074](0074-full-scenarios.md) | 実モデルでの通し評価の上限 | 採用 |
| [0075](0075-public-comparison.md) | 公開店名の比較範囲 | 採用 |
| [0076](0076-delivered-explanations.md) | 連続する回答の説明範囲 | 0077で置換 |
| [0077](0077-conversation-reads.md) | 会話に答える判断と家族内の参照を分ける | 採用 |
| [0078](0078-conversation-evidence.md) | 相談の根拠と外部検索の制限を分けて記録する | 採用 |
| [0079](0079-release-source-index.md) | 調査対象を配備版のソース一覧に固定する | 採用 |
| [0080](0080-candidate-evaluation.md) | 候補の会話処理を本番配備前に検査する | 採用 |
| [0081](0081-conversation-turn.md) | LINEの用件と参照先を受付で確定する | 採用 |

## 新規ADRの基準

層や認可・データ境界を変える、重要な品質特性の間で選択する、撤回に移行作業が必要になる場合に、判断の理由と退けた案を記録する。モデル名・閾値・プロンプト文言の調整や通常の機能追加だけなら、該当する仕様書と回帰テストを更新する。制約を自動検査できる場合はテストやLintで保証する。

## 書き方

[template.md](template.md)の5項目を使い、判断・理由・主要な制約を簡潔に書く。
起動・開発コマンドはREADME、運用・費用・閾値・機能仕様はdocsへ置き、ADRからリンクする。
判断を変える場合は新しいADRを追加し、旧ADRに後続へのリンクを付ける。歴史的な判断を現在の実装に書き換えない。
`pnpm adr:lint`で必須項目、番号の重複、現行表のリンク・採用状態・要約長を検査する。
