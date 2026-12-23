# LINEの話題別会話

LINEのテキスト会話では、話題ごとの履歴とツールを標準で使う。切り替え用の環境変数は不要。新しいD1テーブルやSecretsは不要。家族DO内のSQLiteテーブルは初期化時に作る。

## 名前と愛称

[assistant-config.ts](../src/application/prompts/assistant-config.ts) の `name`（名前）、`aliases`（愛称の配列）、`role`（役割）、`tone`（口調）を編集して再デプロイする。愛称が不要なら空配列にする。LINE公式アカウントの表示名は変更されない。

- 「くろちゃん、明日の予定は？」のように、先頭の名前や愛称の直後が文末、空白、読点、カンマ、感嘆符、疑問符、コロンならメンション相当。引用やボタンには既存の判定を使う。
- 「くろちゃんの返事、見た？」は文脈で判定する。話題の選択や削除・上書きの確認は維持する。専用コマンドはLINEのメンションを使う。
- 宛先判定には名前と愛称を、回答生成には役割と口調も渡す。設定はGitで管理するため個人情報を含めない。

## 受信から回答まで

1. 許可されたグループのテキストを既存のSessionsに保存する。スタンプは対象外。写真・専用コマンド・承認操作は従来の経路を使う。
2. Queueで、直前4発言と今回の発言、直近5話題とタイトル・要約の連続2文字が一致する追加最大3話題の要約と各3発言を使う。判定用には話者をリクエスト内の番号、候補を `t0` などに置き換える。本文自体は外部モデルに送る。デプロイ前に家族と会話データの扱いを確認する。
3. [判定処理](../src/application/decisions/route-conversation.ts)はbot宛、通知提案の必要性、予定の照会、話題を一度に判定する。候補以外のIDは使わない。引用やボタン、確認待ちの質問から話題が決まれば判定を省く。確認待ちの質問が1件なら別の家族の通常発言も回答候補にする。複数あれば引用かボタンで対象を明示する。
4. 話題の履歴は最大24発言と今回の発言。新規なら今回の発言から始める。関連する長期記憶とプロフィールは別に参照する。保存済みの話題要約も8,000バイトの入力枠に収まる範囲で参照する。最新の発言を優先する。送信取消・履歴リセット・期限切れでは元データとともに対応関係も消える。
5. 通常発言は以下の順で扱う。数値は初期設定で、実際の正答率を示すものではない。

| 判定 | 動作 |
| --- | --- |
| bot宛のスコアが0.95以上かつ信頼度が0.90以上 | メンションと同じ処理。予定の照会だけなら参照専用 |
| 上記に届かず、両方とも0.60以上 | 「今のメッセージは私への依頼ですか？」と聞き、回答まで操作しない |
| その他 | 家族同士の会話を静観。期限の提案は必要性が高い場合だけ30分に1回まで |

削除と上書きは、メンションがあってもLINEの確認ボタンが必要。タスク・通知の削除、通知内容や日時の変更、リスト名・項目の変更や削除では、確認した対象と版を再検証する。履歴・記憶・プロフィール削除も専用コマンドの後に確認する。個人のプロフィール削除は本人のみ。これらのボタンは15分で失効し、どちらか一度だけ選べる。宛先確認への「はい」だけで削除は確定しない。

## 話題の管理

LINEでBotをメンションして次のコマンドを送る。番号は一覧で確認する。「話題」は「スレッド」でもよい。

| 操作 | 動作 |
| --- | --- |
| `話題一覧`、`話題一覧 2` | 更新の新しい順に5件ずつタイトル・状態・最終発言日・番号を表示 |
| `話題詳細 #abcd1234` | 保存済みの要約を表示。整理前は要約なしと案内 |
| `話題削除 #abcd1234` | 確認ボタンで原文、要約、根拠が含まれる長期記憶を削除。別の家族も確認可能。版が変われば再確認 |

予定・共有リスト・プロフィールやLINE上のトークは残る。削除に伴う記憶の整理時にグループの未回答の確認ボタンも失効する。送信取消では元の話題の要約を破棄し、残った発言から整理し直す。

家族DOの起動時に既存の発言と話題の対応から自動移行する。処理済みの発言は要約のみ再生成する。原文は30日で失効する。話題は進行中・回答待ち・完了を区別し、最終発言から14日で保管中、180日で要約と根拠IDも削除する。再開すると進行中に戻る。過去に削除済みの原文は復元しない。[ADR-0037](adr/0037-thread-retention.md)

「前に話した旅行の件は？」などは通常の会話でも依頼できる。必要に応じて話題と原文を最大3ラウンド検索する。原文検索は単語の部分一致で、話題・話者・日本時間の日付で絞り込める。各ツールの上限は10件。履歴検索の後は書き込み操作を許可しない。別の話題への転記を避けるため検索を使った回答の本文は履歴に複製せず、検索した旨を残す。

## ツール

LINEで「@くろひつじ ツール一覧」と送ると有効な機能を表示する。「予定のツール一覧」なら予定関連のみ。定義は[ツール一覧](../src/application/tools/registry.ts)で管理する。

| 操作 | LINEでの扱い | 予定MCP |
| --- | --- | --- |
| list_tasks、list_reminders | Geminiが必要な一覧を参照 | 読み取り可能 |
| get_garbage_schedule | ごみ収集設定の参照 | 非公開 |
| create_task、create_reminder、update_reminder | 登録、一覧を参照して更新 | 書き込み有効時 |
| change_task、change_reminder | 一覧を参照して停止・再開・削除 | 書き込み有効時 |
| complete_task | 本人の担当分の完了処理 | 書き込み有効かつ本人連携時 |
| list_collections、manage_collection | 一覧を参照して操作。リスト全体の削除には確認が必要 | 非公開 |
| list_memories、remember | 長期記憶の参照、明示依頼に含まれる原文の保存 | 非公開 |
| search_threads、get_thread、search_conversations | 話題検索、詳細、原文検索 | 非公開 |
| search_web | Tavily設定時のみ。現在の発言から検索語を作成 | 非公開 |
| inspect_code、propose_improvement | ソースの調査と改善提案。実行には別途承認が必要 | 非公開 |

明示依頼では、Geminiが最大3種類の参照をまとめて要求し、結果を見て回答または1件の操作を選ぶ。参照不要の登録などは直接選べる。変更対象は今回取得した一覧と版番号で検証し、操作者・グループ・再送キーはLINEイベントから決める。宛先が曖昧な場合や通知を提案する段階では変更ツールを渡さない。改善承認やURL読み取りは専用処理を使う。

## 障害の調べ方

「今は回答を作れませんでした」などに付く8桁の確認コードでWorkers Logsの `reference` を検索する。1回の処理だけに使うランダムな値。ログの `elapsedMs` は処理開始からの経過時間。上流がHTTPエラーを返した場合は `upstreamStatus` も確認する。本文・ツール引数・モデルの回答・生の例外をログに出さない。

| event | 確認する箇所 |
| --- | --- |
| conversation_decision_failed | 話題判定。明示依頼は新規話題として継続、自発的な参加は見送り |
| conversation_snapshot_failed / conversation_context_failed / conversation_message_too_long | プロフィール・長期記憶の読み込み、発言の長さ |
| conversation_link_failed / conversation_answer_failed | URLの処理、参照専用の回答生成 |
| conversation_tool_failed | 明示依頼のツール選択・検証。同じコードのAPIエラーも確認 |
| conversation_tool_invalid / conversation_tool_read_failed | 操作引数の検証、参照ツールの実行 |
| llm_api_failed / llm_rate_or_budget_limited / llm_timeout / llm_invalid_response | 上流のHTTPエラー、予算・回数制限、時間切れ、応答形式 |
| conversation_commit_failed | 変更の反映に失敗。再実行前に一覧で登録状況を確認 |
| conversation_record_failed | 返信後の会話履歴の記録に失敗 |

## 検証

- ローカルで `pnpm verify`。Workers統合テストは架空の会話とモックを使う。個別に実行する場合は `pnpm test tests/unit/decisions.test.ts` と `pnpm test:workers tests/integration/tool-turn.test.ts tests/integration/line-reminders.test.ts tests/integration/memory.test.ts tests/integration/schedule-mcp.test.ts`。
- AI bindingはローカル開発でも外部通信と費用が発生する。試験用グループで「公園の話」「献立の話」「公園の件、いつだっけ？」と交互に送る。別話題が混ざらず、前の返信を引用して戻れることを確認する。
- Decisionsのアプリ独自の日次上限は設けない。[連投対策](../src/infrastructure/memory/thread-index.ts)は家族単位で通常チャットの自発的な判定のみ直近60秒4回まで。失敗も含む。メンションはこの枠を消費しない。GatewayとGoogle側の設定は別途管理する。
- 2026-12-23に架空データでGateway経由のDecisionsとFlashの関数呼び出しを個別確認した。Decisionsの試験2件は単価指定の有無にかかわらずAnalyticsでモデル名が空、費用が0だった。Google側の無料利用を意味しない。Google側でも使用量と上限を確認する。切り戻すときはWorkerを以前のバージョンに戻す。既存の保存期間や記憶整理は変更しない。

参考 [Decisions API](https://aistudio.google.com/docs/decisions-api)、[モデル単価](https://aistudio.google.com/docs/pricing#gemini-decision-2)、[Gatewayの予算制限](https://developers.cloudflare.com/ai-gateway/features/spend-limits/)、[単価の指定](https://developers.cloudflare.com/ai-gateway/configuration/custom-costs/)。

Workers Logs の `thread_routing` には処理ごとの確認コード、応答モード、候補数、既存話題への一致と引用等による特定の有無を記録する。発言本文、要約、話題ID、話者IDは記録しない。
