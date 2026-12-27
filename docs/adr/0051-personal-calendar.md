# ADR-0051: LINE本人とWeb利用者を結び、Googleの予定は本人が公開範囲を選ぶ

## Status

Accepted (2026-12-27)

Webでの自分の選択と呼び名の初回確定は[0052](0052-family-profile-selection.md)で更新。予定管理と編集権限は[0053](0053-calendar-controls.md)で更新。

## Context

[0040](0040-web-reminders.md)の閲覧用Webは家族共通、[0050](0050-family-calendar.md)は単一の共有カレンダーを扱う。グループの全員が見られる連携コードや名前だけでは本人を確認できない。

## Decision

Web の Access 検証済み issuer と sub を、同じプロバイダーの LINE Login で検証した sub と許可グループの確定済みプロフィールに結ぶ。家族内で各IDを一意とし、D1 の family_members の内部IDを関連付けの基準とする。Google OAuth は別に認可し、本人所有のカレンダーに限る。LINE と MCP には編集権限を与えない。

## Consequences

Web の本人専用APIに限り書き込みを追加する。更新トークンは接続IDに関連付けて暗号化する。新規連携は共有しない。共有後もLINEへの応答前に版を照合する。元のプロフィール削除は連携設定にも波及する。サービスアカウントの併用は終了し、家族用カレンダーも所有者がGoogle OAuthで接続する。

## Enforcement

`pnpm verify` で本人境界、OAuth state、共有後の取り消し、Web の Origin、予定の条件付き更新を検査する。外部設定と本人の同意は[運用手順](../personal-calendar.md)で確認する。
