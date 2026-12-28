# Prompt Vault · Current scope

Organize reusable prompts locally. Private organization bundle imports are disabled.

Keep real prompts outside the checkout. Plugin events for restore are incomplete. Review the project-specific evaluation terms before use.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../tests/auth.test.ts). Compare the observed result with the expected behavior before relying on it.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Disabled** · Private organization bundle imports are disabled by design. [Source](../tests/auth.test.ts)
- **Unavailable** · Restore plugin events are explicitly marked incomplete. [Source](../src/services/PromptVaultService.ts)

## Test references

- [`src/domain/clipboardCompiler.test.ts`](../src/domain/clipboardCompiler.test.ts)
- [`src/domain/composer.test.ts`](../src/domain/composer.test.ts)
- [`src/domain/kbLinking.test.ts`](../src/domain/kbLinking.test.ts)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
