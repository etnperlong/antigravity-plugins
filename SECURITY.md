# Security Policy

## Supported Versions

Only the latest release of each plugin receives security fixes.

## Reporting a Vulnerability

Please do not report security issues in public issues, discussions, or pull requests. Instead, [open a private vulnerability report](https://github.com/etnperlong/antigravity-plugins/security/advisories/new).

Please include:

- The affected plugin and version
- Steps to reproduce, using synthetic data
- The impact you observed or expect

Do not include real API keys, transcripts, or diagnostics logs. If one of your credentials may be exposed, rotate it first.

This project is maintained by one person. Reports are handled on a best-effort basis, and fixes are coordinated through the private advisory before disclosure.

## Scope

In scope:

- Credentials leaking through configuration, diagnostics, or outbound requests
- Ways around the secret redaction applied before requests are sent
- A hook that grants approval or bypasses Antigravity's permission policy
- Requests sent anywhere other than the configured endpoint, including followed redirects
- Code execution or file access triggered by hook input or MCP tool arguments
- Malicious or vulnerable code in the bundled `scripts/*.mjs`

Out of scope:

- Verdict quality from TypeSafe's models, and the TypeSafe service itself (report those to [TypeSafe](https://docs.typesafe.ai))
- Hooks allowing actions on timeouts, network errors, or missing credentials. This fail-open behavior is intentional, and Antigravity's own permissions still apply.
- Attacks that require write access to the user's plugin data directory or environment
