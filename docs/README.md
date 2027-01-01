# ドキュメント

起動・開発コマンドは[リポジトリREADME](../README.md)にまとめる。ここでは現在の仕様・運用と、その判断の履歴を扱う。

| 知りたいこと | 参照先 |
| --- | --- |
| 目的・根拠・未解決事項を引き継ぐ会話の再設計案 | [実モデル11試行の分析と新しい実行計画](secretary-continuity.md)・[Ph1〜6](secretary-continuity.md#phases) |
| 前回の設計と移行の経緯 | [家族秘書の会話設計](secretary-design.md)・[Ph1〜7の実行計画](secretary-design.md#phases) |
| 秘書として何ができれば合格か | [連続会話の32シナリオと採点方法](secretary-scenarios.md) |
| 口座MCP・内訳・月次推移 | [家族の資産管理](family-assets.md) |
| 朝夕の予定と自発提案、LINEでの反応 | [家族への声かけ](proactive.md) |
| 自律行動の検討経緯と個別の確認項目 | [以前の自律行動の計画](autonomy-plan.md) |
| 家族プロフィール、Google OAuth、LINEでの予定操作 | [カレンダー設定](personal-calendar.md) |
| レイヤー、保存先、処理の流れ | [アーキテクチャ](architecture.md) |
| 初回構築、Secrets、LINE設定、Workers Builds、DB更新 | [配備・運用](deployment.md) |
| 実行ログ、疎通や通知の障害調査 | [トラブルシュート](troubleshooting.md) |
| 家族の通知・タスク・共有リスト・ごみ収集予定・Googleログイン | [家族用Web](web.md) |
| LINEとMCPで仕事を依頼する、途中で質問する、資料を改訂する | [家族の仕事と資料](jobs.md) |
| お願いの実行履歴とスペースの実装順・完了条件 | [実行計画](space-plan.md) |
| モデル接続、費用・予算、Web検索 | [AI運用](ai.md) |
| 名前・呼び名の本人確認と削除 | [家族プロフィール](profiles.md) |
| 会話から検索・提案につなぐ仕組みの検討経緯 | [以前の論文調査と再現試験](agent-conversation-design.md) |
| 話題の振り分け、予定ツール、試験手順 | [話題別会話](conversation-threads.md) |
| 直前20発言を使った話題選択・作業再開の設計案 | [実装計画](thread-routing-plan.md) |
| 会話・長期記憶の保存、整理、一覧、削除 | [記憶](memory.md) |
| 予定の質問、繰り返し通知、ゴミ収集設定 | [予定・通知](reminders.md) |
| 担当者別の完了管理・未完了の毎日通知 | [タスク](tasks.md) |
| お店・公園など複数リストの管理 | [共有リスト](lists.md) |
| URLから場所を確認・メンションなしの返答 | [URL参照と会話の続き](links-and-followups.md) |
| 写真・レシート・文字の読み取り | [写真](photos.md) |
| 改善依頼、承認、GitHub設定、修正できる範囲 | [自己改善](improvements.md) |
| 返信から不足を見つけ、手助けと自己改善につなぐ再設計案 | [自己改善の実行計画](self-improvement-plan.md) |
| 単発通知の対応漏れ・再確認と改善計画 | [秘書の振り返り](assistant-review.md) |
| 配備済みの範囲、実機未確認、未実装 | [実装状況と残タスク](remaining-tasks.md) |
| なぜこの構成にしたか | [ADR索引](adr/README.md) |

## 更新方針

現在の仕様は機能別文書、判断の履歴はADR、特定時点の結果は`releases/`に置く。
過去のADRや配備結果を現状に書き換えず、後続へのリンクを付ける。
閾値や料金設定は実装ファイルへの参照を添え、READMEや残タスクへ重複記載しない。
コード上の実装、配備成功、実機で確認した結果を区別する。
