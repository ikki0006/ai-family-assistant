# ADR-0032: LINEとMCPで家族のタスク・リマインダーを共有する

## Status

Accepted (2026-12-23)

残高ツールのモード分離は[ADR-0055](0055-family-assets.md)で廃止。MCPの本人連携は[ADR-0064](0064-mcp-members.md)で複数ユーザー対応へ更新。

## Context

dotsからLINEと同じ予定を確認・操作したい。個人残高は家族の予定と切り離す。

## Decision

- [ADR-0031](0031-private-balance-mcp.md)のAccess検証とStreamable HTTPを共通化する。公開範囲は[ADR-0055](0055-family-assets.md)に従う。
- MCPは構造化入力を許可グループの家族DOへ渡す。同じ排他区間で[ADR-0015](0015-line-reminders.md)と[ADR-0028](0028-assigned-recurring-tasks.md)のユースケース・保存先・配信処理を共有する。LINE会話やLLMには依頼を転送しない。
- 担当者は確定した呼び名から一意に解決する。本人はサーバー設定でGoogleログインを許可した一人とLINE IDを対応付ける。ツールにはLINE IDやグループIDを渡さない。完了は本人と期限を照合する。

## Consequences

新規DBやCronは不要。予定の変更は家族に影響する。本人連携がないと本人指定や完了はできない。公開ツールの変更時はツールを再取得する。

## Enforcement

Workers統合テストで一覧、共有、競合、再送、担当者、認証、ツールの読み取り属性と本人限定の操作を検証する。
