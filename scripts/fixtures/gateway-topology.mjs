import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createTlsServer, request as httpsRequest } from "node:https";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { CookieJar } from "tough-cookie";

export async function listen(server, host = "127.0.0.1", port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return server.address().port;
}

export async function close(server) {
  if (!server?.listening) return;
  server.close();
  server.closeAllConnections();
  await once(server, "close");
}

export async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

export function testTls(directory, domain) {
  const keyPath = join(directory, "tls.key");
  const certPath = join(directory, "tls.crt");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2",
    "-subj", `/CN=${domain}`, "-addext", `subjectAltName=DNS:${domain},DNS:*.${domain},IP:127.0.0.1`,
    "-keyout", keyPath, "-out", certPath,
  ], { stdio: "pipe" });
  return { certPath, cert: readFileSync(certPath), key: readFileSync(keyPath) };
}

export function reverseProxy(tls, gatewayAddress) {
  return createTlsServer(tls, (req, res) => {
    const headers = { ...req.headers };
    for (const name of Object.keys(headers)) {
      if (name === "forwarded" || name.startsWith("x-forwarded-")) delete headers[name];
    }
    headers["x-forwarded-for"] = req.socket.remoteAddress;
    headers["x-forwarded-proto"] = "https";
    const gateway = gatewayAddress();
    if (!gateway) {
      res.writeHead(503).end();
      return;
    }
    const upstream = httpRequest(gateway, { method: req.method, path: req.url, headers }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => res.writeHead(502).end("Proxy could not reach gateway."));
    req.pipe(upstream);
  });
}

export function client(tls, address = "127.0.0.1", jar = new CookieJar()) {
  async function request(url, { method = "GET", form, headers = {} } = {}) {
    const target = new URL(url);
    const cookie = await jar.getCookieString(target.href, { sameSiteContext: "lax" });
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const outgoing = {
      ...headers,
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) } : {}),
    };
    return new Promise((resolve, reject) => {
      const req = httpsRequest(target, {
        method, headers: outgoing, ca: tls.cert, agent: false,
        ...(target.hostname.startsWith("127.") ? {} : {
          lookup: (_hostname, options, callback) => {
            const family = address.includes(":") ? 6 : 4;
            if (options.all) callback(null, [{ address, family }]);
            else callback(null, address, family);
          },
        }),
      }, async (res) => {
        try {
          for (const raw of res.headers["set-cookie"] ?? []) {
            const isHostCookie = raw.startsWith("__Host-");
            if (isHostCookie) {
              assert.match(raw, /; Secure/);
              assert.doesNotMatch(raw, /; Domain=/i);
            }
            await jar.setCookie(raw, target.href, { sameSiteContext: "lax" });
          }
          resolve({
            status: res.statusCode,
            body: await readBody(res),
            headers: res.headers,
            next: res.headers.location ? new URL(res.headers.location, target).href : undefined,
          });
        } catch (error) {
          reject(error);
        }
      });
      req.setTimeout(5000, () => req.destroy(new Error("Fixture request timed out.")));
      req.on("error", reject);
      req.end(body);
    });
  }
  return { request, jar };
}

export function originFixture() {
  const marker = "private preview fixture";
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === "/start") {
      res.writeHead(302, { location: `http://${req.headers.host}/preview?tab=details` }).end();
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "public, max-age=300",
    }).end(JSON.stringify({
      marker, path: req.url, clientIp: req.headers["x-forwarded-for"], headers: req.headers,
    }));
  });
  return { server, marker, hits };
}

export function relayFixture(token) {
  const mailbox = [];
  let accepting = true;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/delivery" || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const message = JSON.parse(await readBody(req));
    assert.deepEqual(Object.keys(message).sort(), ["code", "email", "label"]);
    assert.match(message.code, /^\d{6}$/);
    mailbox.push(message);
    res.writeHead(accepting ? 202 : 503).end();
  });
  return { server, mailbox, accept: (value) => { accepting = value; } };
}

export async function oidcFixture(tls, { clientId, clientSecret, registeredRedirect, identities }) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "local-idp-key", alg: "RS256", use: "sig" };
  const issued = new Map();
  const tokens = new Map();
  const exchanges = [];
  let issuer;
  const server = createTlsServer(tls, async (req, res) => {
    try {
      const url = new URL(req.url, issuer);
      const sendJson = (status, object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(object));
      if (url.pathname === "/.well-known/openid-configuration") {
        sendJson(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
          code_challenge_methods_supported: ["S256"],
        });
        return;
      }
      if (url.pathname === "/authorize" && req.method === "GET") {
        const params = url.searchParams;
        assert.equal(params.get("redirect_uri"), registeredRedirect);
        assert.equal(params.get("client_id"), clientId);
        assert.equal(params.get("response_type"), "code");
        assert.equal(params.get("scope"), "openid email");
        assert.equal(params.get("code_challenge_method"), "S256");
        const loginCookie = /(?:^|;\s*)fixture_login=(ada|lee|outsider)(?:;|$)/.exec(req.headers.cookie ?? "");
        const account = identities[req.headers["x-test-account"] ?? loginCookie?.[1]];
        assert.ok(account, "The synthetic IdP requires an explicit test account.");
        const code = randomUUID();
        issued.set(code, {
          account, nonce: params.get("nonce"), challenge: params.get("code_challenge"),
        });
        const callback = new URL(registeredRedirect);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", params.get("state"));
        res.writeHead(302, { location: callback.href }).end();
        return;
      }
      if (url.pathname === "/token" && req.method === "POST") {
        assert.match(req.headers.authorization, /^Basic /);
        const credentials = Buffer.from(req.headers.authorization.slice(6), "base64").toString();
        const separator = credentials.indexOf(":");
        assert.ok(separator > 0);
        const decode = (value) => new URLSearchParams(`value=${value}`).get("value");
        assert.equal(decode(credentials.slice(0, separator)), clientId);
        assert.equal(decode(credentials.slice(separator + 1)), clientSecret);
        const form = new URLSearchParams(await readBody(req));
        assert.equal(form.get("grant_type"), "authorization_code");
        assert.equal(form.get("redirect_uri"), registeredRedirect);
        const code = form.get("code");
        const grant = issued.get(code);
        assert.ok(grant, "The IdP issues one-time authorization codes.");
        issued.delete(code);
        const challenge = createHash("sha256").update(form.get("code_verifier")).digest("base64url");
        assert.equal(challenge, grant.challenge);
        const idToken = await new SignJWT({ nonce: grant.nonce })
          .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
          .setIssuer(issuer).setAudience(clientId).setSubject(grant.account.sub)
          .setIssuedAt().setExpirationTime("2m").sign(privateKey);
        const token = randomUUID();
        tokens.set(token, grant.account);
        exchanges.push({ redirectUri: form.get("redirect_uri"), sub: grant.account.sub });
        sendJson(200, { access_token: token, token_type: "Bearer", id_token: idToken, expires_in: 120 });
        return;
      }
      if (url.pathname === "/userinfo") {
        const account = tokens.get(req.headers.authorization?.slice("Bearer ".length));
        assert.ok(account, "UserInfo requires a real issued access token.");
        sendJson(200, account);
        return;
      }
      if (url.pathname === "/jwks") {
        sendJson(200, { keys: [jwk] });
        return;
      }
      res.writeHead(404).end();
    } catch (error) {
      sendFixtureFailure(res, error);
    }
  });
  const port = await listen(server);
  issuer = `https://127.0.0.1:${port}`;
  return { server, issuer, exchanges };
}

function sendFixtureFailure(res, error) {
  console.error("OIDC fixture rejected protocol exchange", error.message);
  res.writeHead(400, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "invalid_request" }));
}
