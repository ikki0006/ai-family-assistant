# ADR-0041 手動applyでAccessとWorkerの認証設定を同期する

## Status

Accepted (2026-12-24)

MCP側のメンバー設定は[ADR-0064](0064-mcp-members.md)で拡張。

## Context

AccessとWorkerの許可メールやAUDを別々に更新すると、設定の不一致でログインできなくなる。

## Decision

[ADR-0039](0039-terraform-dispatch.md)の手動ActionsでIdPとチーム名を共有し、認証対象とAUDはMCPとWebで分ける。apply成功後に対象の認証用Worker Secretsだけを一括更新する。コード公開はWorkers Buildsに残す。

## Consequences

同期失敗時に再試行できるよう、リソース差分のないapplyでも同期する。ローカルTerraformは同期を行わない。[配備手順](../deployment.md)に移行と復旧手順を示す。

## Enforcement

scripts/quality/access-sync.test.mjs でplan時の書き込み禁止、更新対象とAUDの分離を検査する。
