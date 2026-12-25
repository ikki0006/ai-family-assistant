# ADR-0046: 定期調査の追記範囲をLINEで承認する

## Status

Accepted (2026-12-25)

## Context

[ADR-0045](0045-saved-revisions.md) の改訂を定期調査でも使う。毎回承認すると無人での更新ができず、無期限の承認では家族の後続編集を取り込んでしまう。

## Decision

LINEで保存済み資料の開始版・検索条件・期間を承認する。同じ調査が追記した版に限って次回の起点を進め、別の改訂が入れば停止する。配信成功時に実行記録と版を同時に公開する。旧版の復元には別途承認を求め、本文を新しい版に複製する。

## Consequences

停止後も保存版を読める。重要な変化の判断はモデルに依存する。自動追記中はこの機能に対応していないWorkerへの切り戻しを避ける。

## Enforcement

`tests/integration/research.test.ts` で失敗・停止・競合・取消を、`tests/integration/tool-turn.test.ts` で承認・復元・無変更・重複実行を検証する。
