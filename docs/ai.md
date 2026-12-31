# AIの接続・予算・外部検索

ここに記す金額・回数はリポジトリの設定値。サービスの最新料金表や円建て請求上限を示すものではない。

## 接続とモデル

実装は[gemini-text-generator.ts](../src/infrastructure/ai/gemini-text-generator.ts)、設定は[infra/ai.tf](../infra/ai.tf)を正とする。
LINEの通常返信、ツール選択、検索判定、URL参照、写真解析、記憶整理、改善相談はすべて `gemini-helium` を使う。話題・宛先の判定は別のDecisions API、承認後の改修は[自己改善](improvements.md)を参照する。

Workerは `AI.gateway(id).run()` からGoogle AI Studioの `generateContent` へ送る。推論設定はlow、最大出力は2048トークン。モデル切替後はGatewayでHeliumの利用量と[Googleの料金](https://aistudio.google.com/docs/pricing#gemini-helium)が予算に反映されることを確認する。

Google AI StudioキーはAI GatewayのStored Keysにprovider `google-ai-studio`・alias `default`で登録する。WorkerにはAI bindingと`AI_GATEWAY_ID`を渡し、GoogleキーをWorkerやTerraformへ複製しない。
GatewayはBYOK専用・認証必須・本文ログとキャッシュ無効。Fuguや他プロバイダーへの自動fallbackはない。過去の試行経路は[ADR-0016](adr/0016-gemini-flash.md)に残す。

## 429と再送

家族LINEの通常テキスト応答では、HTTP 429・502・503・504に限り宛先判定と生成を合わせて最大2回再試行する。1秒後、次は3秒後を基本に、Retry-Afterの秒数または日時まで待つ。指定が5秒を超える場合や、推論の期限・LINE受信から45秒のいずれかまでに待機後500ms以上残らない場合は打ち切る。長時間の制限には効果がない。402、応答不明、タイムアウト、形式エラーは対象外。

設定の「くろひつじの声かけ」に過去30日間の計測済みの発言のうち、再試行した件数と少なくとも一度再試行でHTTP成功となった件数を表示する。回答の正しさやLINE配信の成功は別途確認する。

原文が残っている5分以内の同じ本人の連続した再送で、直前の429案内をLINEが受理し、回答待ちの質問・引用がなく再判定で静観となった場合に受領だけを案内する。通常の家族間の会話では判定不能なら静観を維持する。

## 予算と課金の分離

| 設定 | 現在の値 | 管理元 |
| --- | --- | --- |
| 推論費用の制限 | 直近31日40 USD、直近24時間2 USD | `infra/ai.tf` |
| Gatewayリクエスト数 | 60秒あたり10回、sliding | `infra/ai.tf` |
| 家族の検索回数 | UTC暦月900回 | `reserveSearch` |

会話、検索要否判定、通知操作判定、記憶整理、承認前の相談、[承認後のActions](improvements.md)は同じGatewayと上記の予算を共有する。改修で上限に達すると、通常会話の推論も制限される。月初リセットではなくsliding window。制限時に別経路へ迂回しない。

推論はGoogleおよびOpenAI側への課金、Worker・D1・Queues・DOはCloudflare側、検索はTavily側、自己改善の実行時間はGitHub側で確認する。このBYOK経路はCloudflare AI Gateway Creditsを使わない。Workersプラン代にGoogleの推論代を含めて扱わない。

月1万円の運用目標に対して、税・為替・インフラ料金まで含めた厳密な上限ではない。Gatewayの費用集計や実行中の呼び出しによる超過も考慮する。予算変更はTerraformのplan/applyで反映する。

## 回答の実行制限

通常回答は最大120秒、通知の操作判定は最大30秒。長期記憶整理は別ジョブで最大60秒。短い生成はReply、受信後45秒以降はPushで送る。PushとReplyの切替や再送制約は[運用手順](deployment.md#回答とqueueの運用)を参照する。

ローカルの統合テストではAIをモックする。`pnpm dev`から実AI bindingを使う場合はリモートへの呼び出しになる。外部サービスのデータ利用・保持条件は各契約で確認し、アプリ内の削除と混同しない。

## Web検索（Tavily）

ローカルは`.dev.vars`の`TAVILY_API_KEY`、本番は`pnpm exec wrangler secret put TAVILY_API_KEY`で登録する。
会話メモリを使う通常回答で、Geminiが検索の必要性を判断する。通知・要約では検索しない。
Basic検索を1回答1回、最大5件、1家族あたりUTC暦月900回までに制限する。失敗も使用回数に含む。
Tavilyキーを他用途で使う分は含まないため、無料枠を守る場合はTavily側の従量課金も無効のままにする。
検索本文は保存せず、検索日・参考URL付きの回答を通常の30日履歴に保存する。
search_web を選んだら必要性は再判定しない。選択肢や短い返答では同じ話題の同じ話者の直近の条件も使い、Tavilyには検索語だけを送る。安全に作れなければ確認する。モデルに私的情報の除外を指示するが完全な匿名化は保証しない。
キー未登録の場合は従来どおり検索なしで回答する。

設計判断: [ADR-0012](adr/0012-workers-ai-budget.md)、[ADR-0016](adr/0016-gemini-flash.md)、[ADR-0017](adr/0017-tavily-search.md)。
