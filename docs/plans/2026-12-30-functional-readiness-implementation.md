# my-circle implementation and acceptance plan

30 December 2026 · Proposed work · [Functional readiness audit](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/docs/audits/2026-12-30-functional-readiness.md) · [Planning baseline](https://github.com/splitintech/my-circle/commit/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f).

**Starting point.** The local share gateway and its access decisions worked in a loopback smoke run.

**Accountable roles.** Gateway maintainer owns policy and sessions. The deploying team owns the identity provider, proxy chain, domain and origin.

**Prepare before starting.** Prepare a staging origin, TLS hostname, representative reverse proxy, test identity provider and two members plus one nonmember. Establish the actual trusted proxy hops.

## Remaining audit items

| Audited workflow | Open work recorded in the audit | Steps |
| --- | --- | --- |
| Create a controlled preview | Repeat against the intended upstream with the real domain, TLS and trusted proxy chain. | 1, 2, 4, 5 |
| Admit or deny a reviewer | Demonstrate invitation, denial, revocation and expiry with real test identities. No external invitation was sent. | 2, 3, 4 |

The public version queries returned [@splitin/group-share@0.1.0](https://registry.npmjs.org/@splitin%2Fgroup-share/0.1.0) (HTTP 404). The release steps below use those results as the starting point.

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

## Verification

- Run CLI, core, gateway and UI coverage. `npm test`.
- Run the six loopback policy requests. `npm run smoke`.
- Verify the packed distribution. `npm run check:packed`.

## Recovery and handoff

Revoke the disposable share and invalidate its sessions before removing the origin. If proxy identity is ambiguous, suspend that share until the correct chain and access decisions are revalidated.

## Source and test references

- [src/core/access.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/src/core/access.ts)
- [src/admin/session.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/src/admin/session.ts)
- [examples/local-preview/smoke.mjs](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/examples/local-preview/smoke.mjs)
- [tests/gateway.test.ts](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/tests/gateway.test.ts)
- [docs/operator.md](https://github.com/splitintech/my-circle/blob/0548f10bffcd2a2ab36b57dd64d4d6abc79f289f/docs/operator.md)
