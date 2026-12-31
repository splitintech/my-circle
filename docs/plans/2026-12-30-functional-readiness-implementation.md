# my-circle implementation and acceptance plan

30 December 2026 · Implemented and locally qualified · [Functional readiness audit](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/docs/audits/2026-12-30-functional-readiness.md) · [Planning baseline](https://github.com/splitintech/my-circle/commit/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f).

**Starting point.** The local share gateway and its access decisions worked in a loopback smoke run.

**Accountable roles.** Gateway maintainer owns policy and sessions. The deploying team owns the identity provider, proxy chain, domain and origin.

**Prepare before starting.** Prepare a staging origin, TLS hostname, representative reverse proxy, test identity provider and two members plus one nonmember. Establish the actual trusted proxy hops.

## Remaining audit items

| Audited workflow | Open work recorded in the audit | Steps |
| --- | --- | --- |
| Create a controlled preview | Repeat against the intended upstream with the real domain, TLS and trusted proxy chain. | 1, 2, 4, 5 |
| Admit or deny a reviewer | Demonstrate invitation, denial, revocation and expiry with real test identities. No external invitation was sent. | 2, 3, 4 |

The audited public version [@splitin/group-share@0.1.0](https://registry.npmjs.org/@splitin%2Fgroup-share/0.1.0) returned HTTP 404 when checked again. The current install path builds and installs the tarball from a reviewed source revision.

## Implementation sequence

### 1. Recreate the known access matrix

Run the library/CLI checks and the loopback gateway smoke. Document member and network allowance, missing/revoked shares and untrusted forwarded-address behavior, along with expected response codes.

**Acceptance.** The same six local cases match their baseline before infrastructure changes.

### 2. Deploy the intended topology

Install from the tested source or packed candidate, bind the preview to its real upstream, configure trusted proxies explicitly and connect the test identity provider. Verify redirects, session cookie handling, absolute URLs and forwarded client address for the allowed paths.

**Acceptance.** A signed-in invitee on the approved network reaches the correct origin and the gateway records the expected client address without trusting arbitrary headers.

### 3. Qualify invitation, denial and revocation

Send one invitation to a consenting test identity. Redeem from the intended network, repeat from outside it, try the nonmember identity and revoke an already-open share. Exercise expiry while a session is active and after restart.

**Acceptance.** The operator can correlate the invitation with the admission decision. Revocation and expiry are enforced on the next protected request and persist across the declared storage lifecycle.

### 4. Exercise operational recovery

Rotate a staging session credential using the supported policy, test upstream outage and restart the gateway or its session store. Confirm stale sessions cannot silently regain access and error pages reveal no private upstream content.

**Acceptance.** Logs distinguish origin failure from policy denial. Recovery restores only eligible access, and the operator can suspend a share promptly.

### 5. Qualify the public install path

Install the candidate gateway/package outside the workspace. If the declared npm version is to be distributed, verify the owned registry release and rerun the acceptance cases. Otherwise document exact source installation.

**Acceptance.** A new operator reproduces the staging route and can revoke it using the published instructions.

## Implementation evidence

| Step | Result | Evidence |
| --- | --- | --- |
| 1. Recreate the known access matrix | Passed | The baseline had 34 passing tests and six smoke responses `200 / 403 / 403 / 404 / 404 / 403`. The candidate preserves all six smoke results. The 36 unit tests include email relay coverage. The strict topology check supersedes the mocked OIDC token exchange. |
| 2. Deploy the intended topology | Disposable topology passed | The installed CLI used a real TLS reverse proxy on IPv4 and IPv6 loopback, a wildcard test certificate, a private HTTP origin and a separate test relay. A strict TLS IdP also checked a single registered callback URL, PKCE, authorization-code exchange, signed ID tokens, and verified UserInfo identity. The TLS client used a host-only cookie jar and followed the share-relative rewrite of an absolute origin redirect. |
| 3. Qualify invitation, denial and revocation | Synthetic identities passed | Two invited identities reached the upstream after receiving their codes through the HTTP relay. A known outsider got 403 and an eligible reviewer got 403 on the IPv4 connection outside the approved IPv6 CIDR. The IPv4 request stayed denied when it supplied its own forwarded-address header. Revoking an open share returned 404 immediately and after restarting from the same file store. A short share returned 404 at its expiry and after restart. |
| 4. Exercise operational recovery | Passed | A rejected email delivery returned 503 and its code could not be redeemed. An outstanding code cleared on restart while an existing eligible session still worked. Origin downtime returned a generic 502 and recovery restored eligible access. Rotating the signing key forced a new sign-in. Structured events distinguished origin failure, relay failure, identity, IP and invite denials, revocation and expiry. They recorded effective client IPs and omitted identity and request payloads. |
| 5. Qualify public installation | Packed installation passed | A new consumer installed the candidate tarball offline and loaded all three public entry points in ESM and CommonJS. The topology exercised the installed `group-share` executable. The [operator guide](../operator.md) records the source install, configuration, share and revoke commands. |

### Reproduce the checks

- Run `npm ci`, `npm test`, `npm run build`, `npm run smoke`, and `npm run check:packed`.
- Run `npm run check:topology` with OpenSSL and IPv4/IPv6 loopback available. It creates a disposable store and temporary TLS certificate, starts the installed gateway and fixtures, tests recipient behavior, then removes them.
- Install Chromium with `npx playwright install chromium`, then run `npm run check:topology -- --browser` to add the recipient browser journeys. The [Group Share workflow](../../.github/workflows/ci.yml) runs the topology on Node.js 22 and the browser journeys on Node.js 24.

In Chromium, an invited recipient submitted the email and code forms, reached the original preview URL and received a host-only, Secure, HttpOnly session. Moving that session to the disallowed network returned HTTP 403. Reloading the already-open share after revocation returned HTTP 404. Two fresh browser contexts completed the identity provider’s central callback and returned to the intended share, while a third signed-in account outside the group received HTTP 403. The acceptance run used an isolated TLS certificate and synthetic identities.

### Toolchain audit

The original lockfile reported three critical, one moderate and one low finding.
Vitest 4.1.12 is the first patched Vitest 4 release for the affected mocker and
removes the dependency on Tinypool. Vite stays on the existing major at patched
version 7.3.8. The scoped tsup override selects esbuild 0.28.1 because the tsup
8 line declares esbuild 0.27. These packages are development tools. The updated
lockfile returned zero findings at every severity in `npm audit`.
[Vitest advisory](https://github.com/advisories/GHSA-qxg6-89mg-rqv8) ·
[Tinypool advisory](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) ·
[Vite advisory](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) ·
[esbuild advisory](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)

GitHub's dependency-review job requires Dependency Graph to be enabled in the
repository settings. The npm result covers the audited lockfile and applicable
registry advisories at the time of the run.
[GitHub Dependency Graph setup](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/enable-dependency-graph)

### Deployment acceptance

The deployment owner still needs to attach the real upstream, DNS and certificate,
enumerate the actual proxy chain and network ranges, and wire the team's relay or IdP.
Use two consenting test reviewers and one authorized nonmember to confirm the matrix
from the approved network and a second network. Capture the effective addresses and
access outcomes, revoke the staging share, and verify the next request after expiry.
The local run used only synthetic recipients and delivered codes into the test process.

If the organization wants to distribute the package through npm, the release owner
must configure npm trusted publishing, approve a release, verify the exact version in
the registry, then repeat the installation and topology checks. Until then, use the
reviewed source commit and tarball.

## Recovery and handoff

Revoke the disposable share and invalidate its sessions before removing the origin. If proxy identity is ambiguous, suspend that share until the correct chain and access decisions are revalidated.

## Source and test references

- [src/core/access.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/src/core/access.ts)
- [src/admin/session.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/src/admin/session.ts)
- [examples/local-preview/smoke.mjs](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/examples/local-preview/smoke.mjs)
- [tests/gateway.test.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/tests/gateway.test.ts)
- [docs/operator.md](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/docs/operator.md)
