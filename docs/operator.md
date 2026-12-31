# Operator guide

## DNS, TLS and proxy setup

Choose a parent host such as `share.example.com`. Point both the parent and its
one-level wildcard `*.share.example.com` to the TLS proxy. Cover both names in the
certificate. The parent serves the operator dashboard and, for OIDC, the registered
callback. Each minted subdomain serves its own share.

Set `GROUP_SHARE_BASE_DOMAIN` to the parent DNS name without a scheme or port.
Set `GROUP_SHARE_PUBLIC_PORT` only if clients connect on a nonstandard port.
`GROUP_SHARE_HOST` and `GROUP_SHARE_PORT` control the gateway's internal listener.
Keep the listener and the upstream application on private interfaces or networks.

Configure the public proxy to preserve the original `Host` header and set
`X-Forwarded-For` from the connecting client. At the public boundary, replace any
forwarding headers supplied by the caller. For a chain of your own internal proxies,
append each connecting peer and list the exact trusted proxy CIDRs in
`GROUP_SHARE_TRUSTED_PROXIES`. The gateway walks the chain from right to left and
chooses the first untrusted address. Use the client's office or VPN egress CIDRs in
the group, and verify the effective address before inviting reviewers. Disable
shared caching on these routes. Keep callback query strings and cookies out of TLS
proxy access logs.

Upstream requests receive the effective `X-Forwarded-For` address, the upstream
`Host`, the configured public `X-Forwarded-Host` and `X-Forwarded-Proto`, and application cookies. Share session cookies and Authorization headers
are removed. Same-origin upstream Location headers are rewritten as share-relative
redirects. For applications that generate absolute links in HTML or use a special
base path, configure the application's public URL for the share.

## Install and configure

Use Node.js 20 or later. Build a tarball from a reviewed source revision, then install
it from a separate consumer directory.

```sh
git clone https://github.com/splitintech/my-circle.git
cd my-circle
git checkout <reviewed-commit>
npm ci
npm run build
mkdir -p /absolute/path/to/consumer
npm pack --pack-destination /absolute/path/to/consumer

cd /absolute/path/to/consumer
npm init -y
npm install ./splitin-group-share-0.1.0.tgz
```

| Variable | Purpose |
| --- | --- |
| `GROUP_SHARE_SECRET` | Required signing key. Generate a high-entropy value and store it in the service's secret manager. |
| `GROUP_SHARE_OPERATOR_TOKEN` | Operator login credential. The default is the signing key. |
| `GROUP_SHARE_BASE_DOMAIN` | Public parent DNS name, such as `share.example.com` |
| `GROUP_SHARE_PUBLIC_PORT` | Optional public port for links and OIDC callbacks |
| `GROUP_SHARE_HOST` / `GROUP_SHARE_PORT` | Internal bind address and port, defaulting to `127.0.0.1:8787` |
| `GROUP_SHARE_SECURE` | HTTPS links and secure cookies by default. Set `0` for local HTTP development. |
| `GROUP_SHARE_TRUSTED_PROXIES` | Comma-separated CIDRs of proxies that may supply the forwarded IP |
| `GROUP_SHARE_DEFAULT_CIDRS` | Initial network ranges used when the operator creates the first share in a group |
| `GROUP_SHARE_DATA_DIR` | Persistent data directory for `shares.json` and `groups.json`, defaulting to `~/.config/group-share` |
| `GROUP_SHARE_IDENTITY` | `email-code` (default) or `oidc` |
| `GROUP_SHARE_ACCESS_LOG` | Set `1` for structured recipient access events on stderr |

The CLI file stores support a single gateway on a persistent volume. Serialize
operator writes when using the admin UI and CLI against the same files. The application
can use a durable implementation of `ShareStore` and `GroupStore` for multi-instance
deployments. Outstanding email and OIDC challenges are process-local. An operator
should direct recipients to restart sign-in after a gateway restart during authentication.

### Email sign-in

Set `GROUP_SHARE_DELIVERY_URL` to an HTTPS relay run by your mail team. Loopback HTTP
works for tests on the same device. Set `GROUP_SHARE_DELIVERY_TOKEN` if the relay
expects a bearer token. The gateway posts JSON containing `email`, `label` and
`code`. Have the relay deliver the code to the recipient and return a 2xx response
after accepting the message. Keep payloads out of relay and proxy logs. A missing,
unreachable or rejecting relay returns HTTP 503 and its code cannot be redeemed.

Group members can request codes. To allow additional known test identities to sign
in and exercise the invite-list decision, set `GROUP_SHARE_DIRECTORY` to a JSON file
containing an array of email addresses. Admission still requires group membership.

### OpenID Connect sign-in

Set `GROUP_SHARE_IDENTITY=oidc` and configure
`GROUP_SHARE_OIDC_ISSUER`, `GROUP_SHARE_OIDC_CLIENT_ID` and
`GROUP_SHARE_OIDC_CLIENT_SECRET`. Register a confidential client and this exact
HTTPS callback with the IdP, including the public port when configured.

```text
https://share.example.com/__group-share/callback
```

The CLI discovers HTTPS authorization, token, UserInfo and JWKS endpoints. It uses
the authorization-code flow with PKCE and expects a verified email from UserInfo
with the same subject as the ID token. The parent callback sends the browser back
to the original share. The gateway then verifies the sign-in flow in the initiating
browser, sets a host-only cookie and restores the original path. Group membership
comes from the gateway's invite list.

Embedded callers can use `await OidcIdentity.discover(...)`, or construct
`OidcIdentity` with explicit endpoint settings. If directly managing the adapter,
await `authorizationUrl()` and handle a temporarily full sign-in queue.

## Create, verify and revoke a share

Export the gateway settings in the operator shell. Add the group's email addresses
and actual network ranges before minting. The CLI prints the public share link.
Send it to consenting reviewers using an operator-approved channel.

```sh
npx --offline group-share groups add design ada@example.test
npx --offline group-share groups add design lee@example.test
npx --offline group-share allow design 192.0.2.0/24  # Replace with your real egress CIDR.
npx --offline group-share share --group design --origin https://private-origin.example.test --ttl 3600
npx --offline group-share serve
```

The parent-host operator dashboard has the same core workflow. Under **Who**, enter
reviewer addresses. Under **Where**, enter the origin. Under **How long**, select the
review window. The simple form updates the selected group's membership and uses
the configured CIDRs plus the operator's effective address when the group has no
network yet. The device share sheet sends the link. Advanced controls manage other
groups, networks and revocation.

From a permitted connection, confirm the intended reviewer can authenticate, follow
a redirect and reach the expected app. Repeat with an outsider and with an eligible
reviewer off the permitted network. Revoke using the label from the minted URL, then
refresh an open recipient tab.

```sh
npx --offline group-share revoke <label>
```

The gateway returns HTTP 404 on the next protected request after revocation or
expiry. Preexisting cookies remain subject to the live share, current invite list
and client network on each request.

## Recovery and access events

Set `GROUP_SHARE_ACCESS_LOG=1` to capture timestamps, status, share label,
effective client address and the access outcome. Correlate the relay acknowledgement
and recipient decision by share label and time. Restrict access and retention for both
logs. Gateway events omit email addresses, codes, cookies, path/query, origin URLs,
and credentials.

`not-invited` and `ip-denied` indicate policy denials. `identity-unavailable`
indicates a retryable email delivery failure. `origin-unreachable` with status 502
indicates a transport failure. A network outage returns a generic response; when the
origin recovers, valid sessions are subject to the usual access checks.

To rotate `GROUP_SHARE_SECRET`, replace the service value and restart the gateway.
Recipients and operators sign in again, and in-flight sign-ins restart. Keep the
persistent data directory mounted so stored shares, group policy, revocation and
expiry continue to apply.
