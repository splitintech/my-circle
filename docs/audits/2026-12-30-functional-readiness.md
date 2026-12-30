# my-circle functional readiness audit

30 December 2026 · Reviewed `main` at [d7f6e832ce](https://github.com/splitintech/my-circle/commit/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c).

**The local share gateway and its access decisions worked in a loopback smoke run.**

A Node library, CLI and self-hosted gateway restrict access to an origin using invite lists, email/session identity, network restrictions and expiry. Deployment supplies the origin, identity integration and trusted proxy configuration.

## User workflows and backend coverage

| Workflow | Evidence at this revision | Remaining boundary |
| --- | --- | --- |
| Create a controlled preview | The CLI and gateway tests passed. The runnable example exercised gateway decisions against a loopback destination. | Repeat against the intended upstream with the real domain, TLS and trusted proxy chain. |
| Admit or deny a reviewer | The tests exercise access, session and gateway code. The local example uses sample identities. | Demonstrate invitation, denial, revocation and expiry with real test identities. No external invitation was sent. |

## Verification record

| Check | Entry point | Observed result |
| --- | --- | --- |
| build | `npm run build` | Passed |
| gateway-smoke | `npm run smoke` | Passed |
| tests | `npm test` | Passed · 34 passed (34) |

GitHub reported **success** on the reviewed commit.

- [verify (22)](https://github.com/splitintech/my-circle/actions/runs/51585185172/job/159436736741) — success.
- [verify (24)](https://github.com/splitintech/my-circle/actions/runs/51585185172/job/159436737070) — success.

## Distribution and hosted evidence

GitHub listed no published release for this repository at the time of review. The source revision is identified above.

| Exact package checked | Registry response |
| --- | --- |
| [@splitin/group-share@0.1.0](https://registry.npmjs.org/@splitin%2Fgroup-share/0.1.0) | HTTP 404 · version unavailable from the public registry |

The [public engineering page](https://www.splitin.net/engineering/open-internal-tools/my-circle) returned HTTP 200 with Vercel’s `react-request-ssr` response header and a heading in the original HTML. This checks the product page. The workflow results above describe the executable itself.

## Acceptance still open

Verify expiry and revocation through the deployed gateway, including how it resolves the client address behind the intended proxy.

## Reviewed source

- [src/core/access.ts](https://github.com/splitintech/my-circle/blob/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c/src/core/access.ts)
- [src/admin/session.ts](https://github.com/splitintech/my-circle/blob/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c/src/admin/session.ts)
- [examples/local-preview/smoke.mjs](https://github.com/splitintech/my-circle/blob/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c/examples/local-preview/smoke.mjs)
- [tests/gateway.test.ts](https://github.com/splitintech/my-circle/blob/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c/tests/gateway.test.ts)
- [docs/operator.md](https://github.com/splitintech/my-circle/blob/d7f6e832ce11e1be7ecd73812e26d5a6d87a0e7c/docs/operator.md)
