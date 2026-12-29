# ADR-0061 家族Webの公開データ型

## Status

Accepted

## Context

同じ項目をWorkerとWebで別々に定義していた。片方に項目を足しても、もう片方に変更が必要だと気づきにくい。

## Decision

[0040](0040-web-reminders.md)の公開型に限る方針を維持する。Webの通信アダプターはWebApiを使い、domain/api.tsだけが公開データ型WebDataを参照できる。どちらも型専用の依存とする。WebDataはアプリが公開する結果からJSONの型を導出し、入力は検証スキーマと照合する。

## Consequences

画面ごとの型の転記を減らせる。ルーター全体から直接型を参照するとDOMやWorkerの環境型をWebの内部に持ち込むため、公開データの定義を分ける。権限や送信内容は変更しない。

## Enforcement

依存検査とpolicyで参照元と型専用のimportを限定する。DOMなしの型検査を継続し、web-contract.test.tsでRPCの成功結果と入力型を照合する。
