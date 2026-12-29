# Security policy for Prompt Vault

## Reporting a problem

Use [GitHub private reporting](https://github.com/nobodyproduction5885/app-prompt-vault/security/advisories/new) if the repository offers it. If the form is unavailable, open an issue asking only for a private contact. Keep technical details private until a channel is agreed.

Include the affected commit, operating system, dependency versions, impact and a minimal example using fictional data. Remove credentials, identifying details, logs containing personal paths and private project files. Never post sensitive material in a public issue.

## Review scope

Reports about the current default branch are useful for this source edition. No release support window or response time is guaranteed. See the [project limits](docs/STATUS.md).

Keep real prompts outside the checkout. Plugin events for restore are incomplete. Review the project-specific evaluation terms before use.

Use an isolated copy for evaluation. Inspect installation scripts and dependencies before enabling them. Keep local listeners on loopback unless you have reviewed authentication and network access. Protect backups independently from the checkout.

## Desktop credential storage

Use a disposable keyring for Linux tests. Confirm that a locked or unavailable keyring produces a clear error and leaves credentials out of logs. Verify the [credential adapter](src-tauri/crates/nw-secrets/Cargo.toml) on each supported operating system before storing real secrets. Frontend tests cover a separate part of the application.
