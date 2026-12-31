# ADR-0066 固定仕様による対応漏れの自動改善

## Status

Accepted

## Context

会話の振り返りで同じ対応漏れが分かっても、家族が調査を頼んで仕様を承認するまで修正作業が進まなかった。

## Decision

[0024](0024-contextual-improvements.md)の個別承認を自由記述で維持する。許可グループでは自動改善を標準で有効にし、Webで停止できるようにする。現行配備で反復した症状をアプリ内の固定仕様に変換する。会話から生成した文を自動承認すると個人情報や指示を公開する危険があるため、既存の承認待ち依頼を使わずD1で設定と重複を検査して新規予約する。検証と公開は既存の[0036](0036-improvement-review.md)に従う。自動マージしない。

## Consequences

追加の推論は改善作業の起動時だけ発生する。公開される症状は限定され、家族固有の状況の再現には限界がある。配備をまたぐ単発の問題は自動起動せず、手動で調査できる。

## Enforcement

`tests/integration/briefings.test.ts` で反復と証拠失効、`tests/integration/improvements.test.ts` で有効化・固定仕様・同時実行と再送防止、`web/e2e/briefings.spec.ts` で設定を確認する。[運用手順](../improvements.md#対応漏れの自動改善)。
