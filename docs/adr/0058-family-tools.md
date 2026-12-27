# ADR-0058: 家族MCPとLINEでリスト操作と資料改訂を共有する

## Status

Accepted (2026-12-28)

## Context

[0045](0045-saved-revisions.md)で保留したMCPの資料改訂を、[0055](0055-family-assets.md)の家族単位の認証に合わせて提供する。画面向けの資料一覧は内部の話題IDを含まない。

## Decision

認証済みMCPから家族の共有リスト、ごみ収集予定、保存先と資料を参照できる。リストの更新はLINEと同じ操作と版照合を通す。上書きや削除には確認した現在名を要求する。資料の改訂はキーと版で元の話題を解決し、失効後は保存済みの資料だけ親と保存先を固定して新しい話題で続ける。予約、実行、公開時の検査をLINEと共有する。

## Consequences

MCPの confirmed と confirmedName は認証済みクライアントによる確認の申告であり、本人がボタンを押した証明にはならない。LINEの独立した承認は維持する。会話モデルにはMCPの認証情報や新しい権限を渡さない。

## Enforcement

schedule-mcp.test.ts と research.test.ts で対象名、版の競合、保存先、再送、話題の解決を検証する。
