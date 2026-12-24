# 家族のリマインダー

家族用のWeb画面は既存Workerの `/app/` で開く。対象はLINEの許可グループに登録済みのリマインダー（最大100件）。タスクやゴミ収集の通知、会話、口座は含まない。編集はLINEから行う。新しいD1テーブルは不要。

- 通知予定は早い順に並べ、先頭を「次の通知」に表示する。検索中は先頭も一覧に含める。日時は日本時間。開始が分かる場合は通知時刻と別に表示する。
- 停止中は停止した時点の通知予定、終了は単発の最終予定を表示する。実際の配信成功を示す履歴ではない。
- 表示中は1分ごとに再取得する。手動更新、状態別の検索、ライト・ダーク切り替えに対応する。取得に失敗したときは古い一覧を隠す。

## 初回設定

Cloudflare AccessのWeb専用アプリを用意する。既存のMCP用Accessアプリを家族に開放しない。Web設定がない間は `/app` 以下が503になり、LINE、MCP、healthは従来どおり動く。

1. [Access設定の移行と同期](deployment.md#access設定の移行と同期)に従い、既存Google IdPとチーム名を `TF_ACCESS_COMMON` に設定し、`TF_WEB_ACCESS` に家族の許可メール一覧を登録する。MCPの本人設定は維持する。
2. ActionsでmainからTerraformのplanを確認後、applyする。`<worker>.<subdomain>.workers.dev/app` とその配下にWeb専用のAccessアプリが作成され、Workerの認証設定も同期される。
3. 既存の `LINE_ALLOWED_GROUP_ID` とDBバインディングを使う。シークレットウィンドウで `/app/` を開き、Googleログイン後にLINEの予定と一致すること、許可外のアカウントで拒否されることを確認する。WebからWorkerへ直接送るリクエストも署名、発行元、AUD、期限、ユーザーとメールを検証する。

## くろひつじの画像

画面には `web/src/presentation/mascot/` の透過WebPを `Mascot` から使う。全身の原画はスペースの「くろひつじ｜アプリ用画像素材」にある。ヘッダーとブラウザのタブには通常の立ち絵を元に作った顔アイコン（`face.webp`）を使う。初回の空の一覧は通常の立ち絵、次の通知はあいさつ、読み込み中は考え中、終了した予定があり通知予定が空のときは完了、エラー時はお詫びの姿を使う。状態は文章でも伝える。

## 開発と検証

`pnpm build` はViteの出力を `web/static/app` に生成してからWorkerをビルドする。静的ファイルもWorkerを先に通す。`pnpm web:dev` はVite単独で、実データを取得するAPIやログインを持たない。開発用の認証バイパスは設けない。

```sh
pnpm verify
pnpm exec playwright install chromium
pnpm test:web
```

`pnpm test:web` はローカルのビルド済み画面でAPI応答を架空のデータに置換する。Chromium導入済みの環境では `CHROMIUM_PATH` で実行ファイルも指定できる。PRのWeb checksはランナーに導入済みのGoogle Chromeを使ってスマホとPCの画面を操作し、axeの検査と画面幅の確認を行う。スクリーンショットはActionsの `web-preview` に7日間保存する。実際の家族データや認証情報をテストに使用しない。
