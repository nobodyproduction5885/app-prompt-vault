# Prompt Vault

**Application** · Source under review

Organize reusable prompts locally. Private organization bundle imports are disabled.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`tests/auth.test.ts`](tests/auth.test.ts).

Use a disposable collection with a fictional prompt. Export and restore it, compare the resulting text and check plugin notifications separately. Review the specific evaluation terms.

## Scope and data

Keep real prompts outside the checkout. Plugin events for restore are incomplete. Review the project-specific evaluation terms before use.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and `pnpm@12.11.2`. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
```

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
