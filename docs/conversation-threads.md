# LINEの話題別会話（試験中）

`CONVERSATION_THREADS` は文字列 `true` で有効になる。未設定または `false` では従来の参加判定・会話履歴を使う。新しいD1テーブルやSecretsは不要。家族DO内のSQLiteテーブルは初期化時に作る。

## 受信から回答まで

1. 許可されたグループのテキストを既存のSessionsに保存する。スタンプは対象外。写真・専用コマンド・承認操作は従来の経路を使う。
2. Queueで、直近の発言と最大5話題の各3発言を使う。判定用には話者をリクエスト内の番号、候補を `t0` などに置き換える。本文自体は外部モデルに送る。家族の会話の扱いを確認してから有効化する。
3. [判定処理](../src/application/decisions/route-conversation.ts)はbot宛、通知提案の必要性、予定の照会、話題を一度に判定する。候補以外のIDは使わない。引用やボタン、確認待ちの質問から話題が決まれば判定を省く。通常文での質問への回答は既存の本人確認と文脈判定を通す。
4. 話題の履歴は最大24発言と今回の発言。新規なら今回の発言から始める。関連する長期記憶とプロフィールは別に参照する。既存データを遡って振り分けない。送信取消・履歴リセット・期限切れでは元データとともに対応関係も消える。
5. bot宛と推測した発言では参照だけを許可する。期限の提案は30分に1回まで。確信が低い雑談には返答しない。変更依頼はメンション、bot宛の引用、確認質問への回答から既存処理に渡す。

## ツール

LINEで「@くろひつじ ツール一覧」と送ると有効な機能を表示する。フラグ無効時は予定関連のみ。定義は[ツール一覧](../src/application/tools/registry.ts)で管理する。

| 操作 | LINEでの扱い | 予定MCP |
| --- | --- | --- |
| list_tasks、list_reminders | Geminiが必要な一覧を参照 | 読み取り可能 |
| get_garbage_schedule | ごみ収集設定の参照 | 非公開 |
| create_task、create_reminder、update_reminder | 登録、一覧を参照して更新 | 書き込み有効時 |
| change_task、change_reminder | 一覧を参照して停止・再開・削除 | 書き込み有効時 |
| complete_task | 本人の担当分の完了処理 | 書き込み有効かつ本人連携時 |
| list_collections、manage_collection | 一覧を参照して操作。リスト全体の削除には確認が必要 | 非公開 |
| list_memories、remember | 長期記憶の参照、明示依頼に含まれる原文の保存 | 非公開 |
| search_web | Tavily設定時のみ。現在の発言から検索語を作成 | 非公開 |
| inspect_code、propose_improvement | ソースの調査と改善提案。実行には別途承認が必要 | 非公開 |

明示依頼では、Geminiが最大3種類の参照をまとめて要求し、結果を見て回答または1件の操作を選ぶ。参照不要の登録などは直接選べる。変更対象は今回取得した一覧と版番号で検証し、操作者・グループ・再送キーはLINEイベントから決める。自発的な参加では変更ツールを渡さない。記憶削除・承認・URL付きの発言は従来の処理を使う。

## 検証と有効化の条件

- ローカルで `pnpm verify`。Workers統合テストは架空の会話とモックを使う。個別に実行する場合は `pnpm test tests/unit/decisions.test.ts` と `pnpm test:workers tests/integration/tool-turn.test.ts tests/integration/line-reminders.test.ts tests/integration/memory.test.ts tests/integration/schedule-mcp.test.ts`。
- 実モデルを試す場合だけローカルの `.dev.vars` で上記フラグを有効化する。AI bindingはローカル開発でも外部通信と費用が発生する。試験用グループで「公園の話」「献立の話」「公園の件、いつだっけ？」と交互に送る。別話題が混ざらず、前の返信を引用して戻れることを確認する。
- Decisionsのアプリ独自の日次上限は設けない。[連投対策](../src/infrastructure/memory/thread-index.ts)は家族単位で通常チャットの自発的な判定のみ直近60秒4回まで。失敗も含む。メンションはこの枠を消費しない。GatewayとGoogle側の設定は別途管理する。
- 2026-12-23に架空データでGateway経由のDecisionsとFlashの関数呼び出しを個別確認した。Decisionsの試験2件は単価指定の有無にかかわらずAnalyticsでモデル名が空、費用が0だった。Google側の無料利用を意味しない。先にモデル・トークン数・費用と上限適用を検証し、本番の有効化を判断する。解除時はフラグを外す。既存の保存期間や記憶整理は変更しない。

参考 [Decisions API](https://aistudio.google.com/docs/decisions-api)、[モデル単価](https://aistudio.google.com/docs/pricing#gemini-decision-2)、[Gatewayの予算制限](https://developers.cloudflare.com/ai-gateway/features/spend-limits/)、[単価の指定](https://developers.cloudflare.com/ai-gateway/configuration/custom-costs/)。
