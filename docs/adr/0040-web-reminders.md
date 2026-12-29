# ADR-0040 家族向けWebの認証境界と依存方向

## Status

Accepted (2026-12-24)

個人の連携とWebからの予定操作は[ADR-0051](0051-personal-calendar.md)で拡張。

公開データ型の参照方法は[ADR-0061](0061-web-data.md)で補足。

## Context

スマホからLINEと同じリマインダーを確認したい。家族の閲覧権限は[本人専用のMCP](0031-private-balance-mcp.md)とは異なる。

## Decision

既存Workerの `/app` 配下に画面とAPIを置く。専用のAccessアプリを使い、静的ファイルもWorkerで認証する。本人専用のMCP、LINE署名、個人資産の認可は独立して維持する。サーバーは許可グループの既存リポジトリを読むだけで、内部IDを返さない。

Web側もdomain、application、presentation、infrastructure、bootstrapに分ける。Worker側との共有はHono RPCの公開型に限定する。

## Consequences

同一オリジンで配備できる。静的ファイル取得にも認証が必要になる。将来の書き込みや資産参照には操作別の認可が必要になる。

## Enforcement

依存検査、DOMを含めない型検査、通信・永続保存・色の規約、署名付きJWTとD1の結合テスト、Playwrightで検証する。[操作と設定](../web.md)
