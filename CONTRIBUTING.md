# Contributing to Atlas

Bug reports, fixes, docs and ideas are welcome.

## Before you start

- **Bug:** open an issue with the version, what you did, what you expected and what happened.
- **Larger change:** open an issue first, so we can agree on the approach before you write code.
- **Security problem:** do not open an issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node 22 or later, pnpm 11 and Docker.

```sh
pnpm install
cp .env.example .env
pnpm dev
```

[development.md](docs/guide/development.md) explains the setup in full. [AGENTS.md](AGENTS.md) holds the code rules; they apply to people and to AI agents.

## Make the change

1. Fork the repository and branch from `main`.
2. Add a test that fails without your change.
3. If behaviour changes, update the docs in the same pull request.
4. Run `pnpm gate`: types, lint, tests with coverage, build and bundle size.
5. If the screen changes, run `pnpm e2e` for the affected files and add before and after screenshots.
6. Open the pull request. Say what changed and why.

Coverage floors and bundle budgets are not lowered to make a change pass.

## Licence of your contribution

Atlas is licensed under AGPL-3.0 with the additional terms in [NOTICE](NOTICE). By contributing, you agree that your contribution is licensed under the same terms, and you confirm that you have the right to submit it. You keep your copyright.

Sign off every commit with `git commit -s`. The `Signed-off-by` line, with your name and email, certifies the [Developer Certificate of Origin 1.1](https://developercertificate.org/): you wrote the change, or may pass it on under this licence.

New source files start with the two licence lines the other files have; `pnpm lint:licence` checks them. Do not remove or hide the "from SSPART" credit.

Please follow the [code of conduct](CODE_OF_CONDUCT.md).
