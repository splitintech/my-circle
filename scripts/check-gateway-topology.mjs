import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { client, close, listen, oidcFixture, originFixture, relayFixture, reverseProxy, testTls } from "./fixtures/gateway-topology.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const browserTests = process.argv.includes("--browser") ? await import("./fixtures/recipient-browser.mjs") : null;
const workspace = mkdtempSync(join(tmpdir(), "my-circle-gateway-"));
const baseDomain = "share.example.test";
const initialSecret = "fixture-secret-initial";
const rotatedSecret = "fixture-secret-rotated";
const relayToken = "fixture-mail-token";
const identities = {
  ada: { sub: "ada", email: "ada@example.test", email_verified: true },
  lee: { sub: "lee", email: "lee@example.test", email_verified: true },
  outsider: { sub: "outsider", email: "outsider@example.test", email_verified: true, groups: ["design"] },
  unverified: { sub: "unverified", email: "ada@example.test", email_verified: false },
};
const signInPath = "/__group-share/signin";
const verifyPath = "/__group-share/verify";
const callbackPath = "/__group-share/callback";
const log = [];
const servers = [];
let gateway;
let gatewayUrl;
let environment;

function installed(args) {
  return execFileSync(join(workspace, "node_modules", ".bin", "group-share"), args, {
    cwd: workspace, env: environment, encoding: "utf8",
  }).trim();
}

async function serve(extra = {}) {
  gateway = spawn(join(workspace, "node_modules", ".bin", "group-share"), ["serve"], {
    cwd: workspace, env: { ...environment, ...extra }, stdio: ["ignore", "ignore", "pipe"],
  });
  const child = gateway;
  gatewayUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Gateway startup timed out.")), 10_000);
    const lines = createInterface({ input: child.stderr });
    lines.on("line", (line) => {
      const ready = line.match(/^group-share listening on (\S+) for /);
      if (ready) {
        clearTimeout(timeout);
        resolve(ready[1]);
      }
      else if (line.startsWith("{")) log.push(JSON.parse(line));
      else console.error(line);
    });
    child.once("error", reject);
    child.once("exit", (status) => reject(new Error(`Gateway exited with status ${status}.`)));
    lines.once("close", () => clearTimeout(timeout));
  });
}

async function stopGateway() {
  if (!gateway || gateway.exitCode !== null || gateway.signalCode) return;
  const stopped = once(gateway, "exit");
  gateway.kill();
  await stopped;
  gateway = undefined;
  gatewayUrl = undefined;
}

function urlLabel(url) {
  return new URL(url).hostname.split(".")[0];
}

function status(response, expected) {
  assert.equal(response.status, expected, response.body || response.headers.location);
  return response;
}

async function emailChallenge(browser, share, email, mailbox, path = "/start") {
  const initial = status(await browser.request(new URL(path, share)), 302);
  const page = status(await browser.request(initial.next), 200);
  assert.match(page.body, /name="email"/);
  const next = new URL(initial.next).searchParams.get("next");
  const form = status(await browser.request(new URL(signInPath, share), {
    method: "POST", form: { email, next },
  }), 200);
  assert.match(form.body, /name="code"/);
  const delivery = mailbox.at(-1);
  assert.equal(delivery.email, email);
  assert.equal(delivery.label, urlLabel(share));
  return { next, delivery };
}

async function redeem(browser, share, { next, delivery }, expected = 302) {
  const response = status(await browser.request(new URL(verifyPath, share), {
    method: "POST", form: { email: delivery.email, code: delivery.code, next },
  }), expected);
  if (expected === 302) {
    assert.equal(response.next, new URL(next, share).href);
    assert.match(response.headers["set-cookie"][0], /^__Host-group-share=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  }
  return response;
}

async function oidcSignIn(browser, share, account, expected = 302) {
  const protectedPath = "/preview?tab=oidc";
  const initial = status(await browser.request(new URL(protectedPath, share)), 302);
  const authorization = status(await browser.request(initial.next), 302);
  const provider = status(await browser.request(authorization.next, {
    headers: { "x-test-account": account },
  }), 302);
  const callback = status(await browser.request(provider.next), 302);
  assert.equal(new URL(callback.next).origin, new URL(share).origin);
  const complete = status(await browser.request(callback.next), expected);
  if (expected === 302) assert.equal(complete.next, new URL(protectedPath, share).href);
  return complete;
}

try {
  const npmEnvironment = { ...process.env, npm_config_cache: join(workspace, "npm-cache") };
  const pack = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", workspace], {
    cwd: root, env: npmEnvironment, encoding: "utf8",
  }))[0];
  assert.ok(pack.files.some(({ path }) => path === "licenses/oauth4webapi-MIT.txt"));
  writeFileSync(join(workspace, "package.json"), '{"name":"gateway-topology","private":true}\n');
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", join(workspace, pack.filename)], {
    cwd: workspace, env: npmEnvironment, stdio: "pipe",
  });

  const tls = testTls(workspace, baseDomain);
  const edge6 = reverseProxy(tls, () => gatewayUrl);
  servers.push(edge6);
  const edgePort = await listen(edge6, "::1");
  const edge4 = reverseProxy(tls, () => gatewayUrl);
  servers.push(edge4);
  await listen(edge4, "127.0.0.1", edgePort);
  const origin = originFixture();
  servers.push(origin.server);
  const originPort = await listen(origin.server);
  const originUrl = `http://127.0.0.1:${originPort}`;
  const relay = relayFixture(relayToken);
  servers.push(relay.server);
  const relayPort = await listen(relay.server);
  const directory = join(workspace, "directory.json");
  writeFileSync(directory, JSON.stringify([identities.outsider.email]));

  environment = {
    PATH: process.env.PATH,
    NODE_EXTRA_CA_CERTS: tls.certPath,
    GROUP_SHARE_SECRET: initialSecret,
    GROUP_SHARE_OPERATOR_TOKEN: "fixture-operator-token",
    GROUP_SHARE_DATA_DIR: join(workspace, "persistent"),
    GROUP_SHARE_BASE_DOMAIN: baseDomain,
    GROUP_SHARE_PORT: "0",
    GROUP_SHARE_PUBLIC_PORT: String(edgePort),
    GROUP_SHARE_HOST: "127.0.0.1",
    GROUP_SHARE_TRUSTED_PROXIES: "127.0.0.1/32",
    GROUP_SHARE_DIRECTORY: directory,
    GROUP_SHARE_DELIVERY_URL: `http://127.0.0.1:${relayPort}/delivery`,
    GROUP_SHARE_DELIVERY_TOKEN: relayToken,
    GROUP_SHARE_ACCESS_LOG: "1",
  };

  installed(["groups", "add", "design", identities.ada.email]);
  installed(["groups", "add", "design", identities.lee.email]);
  installed(["allow", "design", "::1/128"]);
  const mint = (...args) => installed(["share", "--group", "design", "--origin", originUrl, ...args]);
  const activeShare = mint();
  const revokedShare = mint();
  const recoveryShare = mint();
  assert.equal(new URL(activeShare).host, `${urlLabel(activeShare)}.${baseDomain}:${edgePort}`);
  assert.equal(new URL(activeShare).protocol, "https:");
  await serve();

  const adminOrigin = `https://${baseDomain}:${edgePort}`;
  const operator = client(tls);
  const adminLogin = status(await operator.request(`${adminOrigin}/__group-share/admin/login`, {
    method: "POST", form: { token: environment.GROUP_SHARE_OPERATOR_TOKEN },
  }), 302);
  assert.equal(adminLogin.next, `${adminOrigin}/`);
  assert.match(status(await operator.request(`${adminOrigin}/?group=design`), 200).body, new RegExp(recoveryShare));

  const member = client(tls, "::1");
  const secondMember = client(tls, "::1");
  const offNetwork = client(tls, "127.0.0.1", member.jar);
  const outsider = client(tls, "::1");
  const arbitraryForwarding = { "x-forwarded-for": "::1", "forwarded": "for=::1" };
  const admitted = await redeem(member, activeShare, await emailChallenge(member, activeShare, identities.ada.email, relay.mailbox));
  const landing = status(await member.request(admitted.next), 302);
  assert.equal(landing.next, new URL("/preview?tab=details", activeShare).href);
  const preview = status(await member.request(landing.next), 200);
  assert.equal(preview.headers["cache-control"], "private, no-store");
  const payload = JSON.parse(preview.body);
  assert.equal(payload.marker, origin.marker);
  assert.equal(payload.path, "/preview?tab=details");
  assert.equal(payload.clientIp, "::1");
  assert.equal(payload.headers.host, new URL(originUrl).host);
  assert.equal(payload.headers["x-forwarded-host"], new URL(activeShare).host);
  assert.equal(payload.headers["x-forwarded-proto"], "https");
  assert.equal(payload.headers.cookie, undefined);
  assert.equal(await member.jar.getCookieString(revokedShare), "");
  assert.equal(await member.jar.getCookieString(`http://${new URL(activeShare).host}`), "");

  const second = await redeem(secondMember, activeShare, await emailChallenge(secondMember, activeShare, identities.lee.email, relay.mailbox));
  status(await secondMember.request(second.next), 302);
  const deniedByIp = status(await offNetwork.request(landing.next, { headers: arbitraryForwarding }), 403);
  assert.match(deniedByIp.body, /office network or VPN/);
  const deniedByMembership = await redeem(outsider, activeShare, await emailChallenge(outsider, activeShare, identities.outsider.email, relay.mailbox));
  assert.match(status(await outsider.request(deniedByMembership.next), 403).body, /invite list/);
  status(await member.request(`https://aaaaaaaaaaaaaaaa.${baseDomain}:${edgePort}/`), 404);
  console.log("Packed CLI: TLS navigation, absolute origin redirect, secure host cookies, two invitees, nonmember and off-network denial.");

  if (browserTests) {
    const share = mint();
    await browserTests.checkEmailRecipient({
      share, domain: baseDomain, tls, mailbox: relay.mailbox, email: identities.ada.email,
      revoke: () => installed(["revoke", urlLabel(share)]),
    });
  }
  relay.accept(false);
  const rejected = status(await member.request(new URL(signInPath, recoveryShare), {
    method: "POST", form: { email: identities.ada.email },
  }), 503);
  assert.match(rejected.body, /delivery is temporarily unavailable/);
  await redeem(member, recoveryShare, { delivery: relay.mailbox.at(-1), next: "/" }, 403);
  relay.accept(true);
  const abandoned = await emailChallenge(member, recoveryShare, identities.ada.email, relay.mailbox, "/preview");
  await stopGateway();
  await serve();
  await redeem(member, recoveryShare, abandoned, 403);
  status(await member.request(landing.next), 200);

  await redeem(member, revokedShare, await emailChallenge(member, revokedShare, identities.ada.email, relay.mailbox));
  status(await member.request(new URL("/preview", revokedShare)), 200);
  assert.equal(installed(["revoke", urlLabel(revokedShare)]), `revoked ${urlLabel(revokedShare)}`);
  status(await member.request(new URL("/preview", revokedShare)), 404);

  const expiryShare = mint("--ttl", "7");
  const expiry = Date.now() + 7000;
  await redeem(member, expiryShare, await emailChallenge(member, expiryShare, identities.ada.email, relay.mailbox));
  status(await member.request(new URL("/preview", expiryShare)), 200);
  await sleep(Math.max(0, expiry - Date.now()));
  status(await member.request(new URL("/preview", expiryShare)), 404);
  await stopGateway();
  await serve();
  status(await member.request(new URL("/preview", expiryShare)), 404);
  status(await member.request(new URL("/preview", revokedShare)), 404);
  console.log("Packed CLI: rejected delivery cannot be redeemed, pending codes clear on restart, and active revocation and expiry survive restart.");

  await close(origin.server);
  const outage = status(await member.request(landing.next), 502);
  assert.equal(outage.body, "Origin unreachable.");
  assert.doesNotMatch(outage.body, /private preview fixture/);
  assert.match(status(await offNetwork.request(landing.next), 403).body, /office network or VPN/);
  const recoveredOrigin = originFixture();
  servers.push(recoveredOrigin.server);
  await listen(recoveredOrigin.server, "127.0.0.1", originPort);
  status(await member.request(landing.next), 200);
  await stopGateway();
  await serve({ GROUP_SHARE_SECRET: rotatedSecret });
  const stale = status(await member.request(landing.next), 302);
  assert.equal(new URL(stale.next).pathname, signInPath);
  const renewed = await redeem(member, activeShare, await emailChallenge(member, activeShare, identities.ada.email, relay.mailbox, "/preview"));
  status(await member.request(renewed.next), 200);
  status(await offNetwork.request(renewed.next), 403);
  status(await member.request(new URL("/preview", revokedShare)), 404);
  status(await member.request(new URL("/preview", expiryShare)), 404);
  for (let i = 0; !log.some((event) => event.outcome === "share-expired") && i < 20; i += 1) await sleep(20);
  const observed = (outcome, label, ip, code) => assert.ok(log.some((event) =>
    event.outcome === outcome && event.label === label && event.clientIp === ip && event.status === code), outcome);
  observed("origin-response", urlLabel(activeShare), "::1", 200);
  observed("origin-unreachable", urlLabel(activeShare), "::1", 502);
  observed("not-invited", urlLabel(activeShare), "::1", 403);
  observed("ip-denied", urlLabel(activeShare), "127.0.0.1", 403);
  observed("identity-unavailable", urlLabel(recoveryShare), "::1", 503);
  observed("identity-rejected", urlLabel(recoveryShare), "::1", 403);
  observed("identity-completed", urlLabel(activeShare), "::1", 302);
  observed("share-revoked", urlLabel(revokedShare), "::1", 404);
  observed("share-expired", urlLabel(expiryShare), "::1", 404);
  for (const event of log) assert.deepEqual(Object.keys(event).sort(), ["clientIp", "label", "outcome", "status", "timestamp"]);
  const serialized = JSON.stringify(log);
  for (const privateValue of [initialSecret, rotatedSecret, relayToken, originUrl, "/preview", ...Object.values(identities).map((identity) => identity.email)]) {
    assert.ok(!serialized.includes(privateValue));
  }
  console.log("Packed CLI: origin downtime and recovery, session signing-key rotation, and distinct privacy-minimized access events.");

  await stopGateway();
  const clientId = "gateway-fixture";
  const clientSecret = "oidc-fixture-secret";
  const registeredRedirect = new URL(callbackPath, adminOrigin).href;
  const idp = await oidcFixture(tls, { clientId, clientSecret, registeredRedirect, identities });
  servers.push(idp.server);
  await serve({
    GROUP_SHARE_IDENTITY: "oidc",
    GROUP_SHARE_OIDC_ISSUER: idp.issuer,
    GROUP_SHARE_OIDC_CLIENT_ID: clientId,
    GROUP_SHARE_OIDC_CLIENT_SECRET: clientSecret,
    GROUP_SHARE_SECRET: rotatedSecret,
  });
  const adaOidc = client(tls, "::1");
  const leeOidc = client(tls, "::1");
  const nonmemberOidc = client(tls, "::1");
  const unverifiedOidc = client(tls, "::1");
  const adaLogin = await oidcSignIn(adaOidc, activeShare, "ada");
  status(await adaOidc.request(adaLogin.next), 200);
  const leeLogin = await oidcSignIn(leeOidc, activeShare, "lee");
  status(await leeOidc.request(leeLogin.next), 200);
  const outsiderLogin = await oidcSignIn(nonmemberOidc, activeShare, "outsider");
  status(await nonmemberOidc.request(outsiderLogin.next), 403);
  await oidcSignIn(unverifiedOidc, activeShare, "unverified", 403);
  status(await client(tls, "127.0.0.1", adaOidc.jar).request(adaLogin.next), 403);
  assert.deepEqual(idp.exchanges, ["ada", "lee", "outsider", "unverified"].map((sub) => ({
    sub, redirectUri: registeredRedirect,
  })));
  console.log("Packed CLI: TLS OIDC discovery, fixed registered callback, PKCE token exchange, signed ID token and verified email.");
  if (browserTests) {
    await browserTests.checkOidcRecipients({ share: activeShare, domain: baseDomain, tls, issuer: idp.issuer });
  }
} finally {
  await stopGateway();
  for (const server of servers.reverse()) await close(server);
  rmSync(workspace, { force: true, recursive: true });
}
