# Contributing to Waftmail

English · [简体中文](CONTRIBUTING.zh-CN.md)

Bug reports, documentation improvements, and code contributions are welcome. See the [README](README.md) for setup and local development. For changes involving mail, the database, or credentials, follow the [project development rules (Chinese)](AGENTS.md).

## Reporting an issue

Include the Waftmail version, operating system version and architecture, account type, steps to reproduce, and expected behavior. Use example addresses and synthetic messages in place of personal information. [GitHub Issues](https://github.com/peng2132/WaftMail/issues)

Report vulnerabilities privately through the channel described in the [Security Policy](SECURITY.md).

## Opening a pull request

1. Create a branch from the latest `main`, or fork the repository first. Keep each pull request focused on one issue or feature.
2. Run the relevant checks and record the platforms tested, commands run, and results. [Testing requirements (Chinese)](docs/testing.md)
3. Explain what changed, how you verified it, and any known risks. For interface changes, include a screenshot or recording with personal information removed. For data migrations, explain compatibility and how to recover data.
4. Address CI failures and review feedback. Merging requires a passing `verify` check and compliance with the repository rules.

Confirm that you have the right to contribute the code, assets, and documentation you submit. Contributions are covered by the [Apache License 2.0](LICENSE).
