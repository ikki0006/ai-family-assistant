# ADR-0031: 個人残高を認証付きRemote MCPに分離する

## Status

Accepted (2026-11-03)

予定モードとの切り替えは[ADR-0032](0032-schedule-mcp.md)で追加。
本人専用のモードと共有範囲は[ADR-0055](0055-family-assets.md)で変更。

## Context

本人が提供する口座残高をOpenAI dotsから保存・参照したい。既存のLINE家族会話とはデータと権限が異なる。

## Decision

- 同じWorkerの`/mcp`に公式TypeScript SDKのステートレスStreamable HTTPを追加する。セッション用DO・Queue・MCP Eventsは追加しない。
- application/balancesが検証と集計、専用portとD1 repositoryが永続化、presentation/routerがMCP、bootstrapが配線を担当する。
- 既存D1内の`private_balance_*`テーブルに論理分離する。LINEの会話・記憶整理・通知・検索・LLMへ配線しない。D1管理者からの物理的分離ではない。
- GoogleログインとCloudflare Access Managed OAuthを採用する。Terraformで既存Workerの /mcp のみを対象にし、Google IdPと本人メール、動的登録のコールバックを限定する。OAuth Discoveryとクライアントのアクセストークン処理はAccessに任せる。
- WorkerはCf-Access-Jwt-Assertionのみを使い、チームの公開鍵でRS256署名、issuer、AccessアプリAUD、exp、iatの存在、本人メールとsubを検証する。Authorizationやメールヘッダー単独は信用しない。Access JWTに独自スコープを要求しない。現在の登録・追記の条件は[ADR-0055](0055-family-assets.md)を参照。
- 所有者は検証済みissuer＋sub。全SQLでowner_idを拘束する。LINE ID・ツール引数は認証に使わない。
- 残高は整数円のスナップショットを追記する。基準日時と保存日時をUTCのISO 8601で分離し、最新はas_of DESC、同時刻はsequence DESCで確定する。sequenceはDB保存順序であり、クライアントが指定できない。
- owner_id＋冪等キーをUNIQUE制約で保護し、INSERTと既存結果取得をD1 batchで実行する。同一内容は元の保存結果、異なる内容はエラー。キーは口座をまたいで所有者内で一意。
- 合計は口座ごとの最新1件だけをBigIntで加算し、JSONでは整数の10進文字列にする。未記録口座はnullとして合計から除外する。

## Consequences

外部OAuth設定とdot上の接続操作が必要。未設定時は503、未認証時は401で拒否する。金融データやトークンをログに出さない。本人提供の記録であり銀行照合・現在残高の保証はしない。
create_accountには冪等キーを導入しないため、応答不明時はlist_accountsで確認してから再実行する。
残高削除ツール、UI、銀行接続、自動取得、家族共有は今回の対象外。家族の「記憶を削除」操作はこの記録に影響しない。

## Enforcement

`pnpm verify`で既存機能と合わせて検査する。Workers内の公式MCPクライアントとローカルD1で初期化・ツール実行・認証・所有権・並行実行・訂正順序を検証する。依存検査で金融port/repositoryのLINE側への直接取り込みを禁止する。
本番migration・デプロイ・OAuth設定・dot実機接続は別途ユーザーが行う。手順はREADMEの「個人残高Remote MCP」を参照。
