# ADR-0039 Terraformの本番操作を手動で起動する

## Status

Accepted (2026-12-24)

Access設定の同期は[ADR-0041](0041-access-sync.md)で拡張。

## Context

[ADR-0008](0008-workers-builds-and-provisioned-resources.md)でローカルに限定したインフラ操作を、端末の設定に依存せず実行できるようにする。

## Decision

Workers Buildsによるアプリ公開とは独立して、mainから手動起動するGitHub ActionsでTerraformのplanとapplyを選択できるようにする。ローカルと同じR2のstateとロックを使用する。

## Consequences

Actionsに本番インフラの編集権限が必要になる。計画ファイルには機密情報が含まれるため実行間で共有せず、apply時に再計画する。手順は[配備手順](../deployment.md)に記載する。

## Enforcement

手動起動、mainの照合、実行の直列化をworkflowで行う。plan時の書き込み防止と本番stateの確認をテストする。
