# ADR-0055 家族の資産と本人の残高を分けて読む

## Status

Accepted

## Context

個人MCP（0031）の履歴を本人がWebで管理し、Webで登録した口座を家族で管理する。

## Decision

Webと口座MCPは検証済みissuerとsubで所有者を決定する。予定MCP・Web・資産MCPは別AUDを要求する。同じグループの家族Web全員が登録した口座と履歴を閲覧できる。更新は登録者のみ。LINEは金額を含まない案内だけを扱う。

## Consequences

MCPの円総額を保存の単位にし、内訳と換算根拠はその記録に紐付ける。本人の確認前の既存口座は非公開。家族Webの閲覧権限はAccessで制御する。

## Enforcement

依存検査で本人用の処理とD1アクセスを限定し、ローカルD1で所有者分離と共有範囲を検証する。
