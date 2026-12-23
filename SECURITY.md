# Security policy

## Supported versions

| Version | Security fixes |
| --- | --- |
| Latest release | Yes |
| Earlier releases | No. Update to the latest release |

A fix is published as a new release, and the release notes name the problem after the fix is available. Releases contain source code only, so build the fixed version from its tag.

## Report a vulnerability

Do not open a public issue, and do not put the details in a pull request.

1. Use **Security → Report a vulnerability** on GitHub. This sends a private report.
2. If that option is not available, open an issue that asks for a private contact. Leave out the details.

Include this information in the report:

- The platform and OS version, and the release or commit you built.
- The steps to reproduce the problem. Use synthetic notes and a test server.
- What an attacker can read or do.

Never send real notes, server addresses, session tokens or credentials.

## What to expect

One person maintains this project in spare time, so there is no fixed response time. You get a reply when the report is read, and a second one when the fix is released or when the report is declined with the reason. Please keep the report private until then.

## In scope

- A dashboard or HTML page that reaches the network, reads notes without approval, or leaves its sandbox.
- A session token or saved copy that another app, a backup or another account can read.
- An attachment that the app shows although its size or SHA-256 does not match.
- A connection that accepts plain HTTP or follows a redirect.
- Access to a document after the server refused it to the app.

## Out of scope

- Problems in Baalda itself. Report them to the [Baalda project](https://github.com/naveedharri/baalda).
- A phone that is rooted, jailbroken or unlocked in the hands of the attacker.
- Saved copies that stay readable while the server gives no answer about them. The README describes this limit.
- Problems in a library without a way to use them through NoteGlade. Report those to the library.
