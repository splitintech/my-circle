import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { chromium } from "playwright";

function launch(tls, domain, address) {
  const publicKey = new X509Certificate(tls.cert).publicKey.export({ type: "spki", format: "der" });
  const fingerprint = createHash("sha256").update(publicKey).digest("base64");
  return chromium.launch({
    args: [
      "--no-proxy-server",
      `--ignore-certificate-errors-spki-list=${fingerprint}`,
      `--host-resolver-rules=MAP *.${domain} ${address}, MAP ${domain} ${address}`,
    ],
  });
}

export async function checkEmailRecipient({ share, domain, tls, mailbox, email, revoke }) {
  const browser = await launch(tls, domain, "[::1]");
  try {
    const member = await browser.newContext();
    const page = await member.newPage();
    await page.goto(new URL("/start", share).href);
    await page.locator('input[name="email"]').fill(email);
    await page.getByRole("button", { name: "Send code" }).click();
    const codeField = page.locator('input[name="code"]');
    await codeField.waitFor();
    const delivery = mailbox.at(-1);
    assert.equal(delivery.email, email);
    await codeField.fill(delivery.code);
    await Promise.all([
      page.waitForURL("**/preview?tab=details"),
      page.getByRole("button", { name: "Continue" }).click(),
    ]);
    const response = await page.reload();
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).clientIp, "::1");
    const session = (await member.cookies()).find((cookie) => cookie.name === "__Host-group-share");
    assert.ok(session?.httpOnly && session.secure && session.sameSite === "Lax");
    assert.equal(session.domain, new URL(share).hostname);

    const offNetwork = await launch(tls, domain, "127.0.0.1");
    try {
      const sameSession = await offNetwork.newContext({ storageState: await member.storageState() });
      const restricted = await sameSession.newPage();
      assert.equal((await restricted.goto(page.url())).status(), 403);
    } finally {
      await offNetwork.close();
    }
    revoke();
    assert.equal((await page.reload()).status(), 404);
    console.log("Chromium verified the email forms, effective network, secure session and open-share revocation.");
  } finally {
    await browser.close();
  }
}

export async function checkOidcRecipients({ share, domain, tls, issuer }) {
  const browser = await launch(tls, domain, "[::1]");
  try {
    for (const [account, status] of [["ada", 200], ["lee", 200], ["outsider", 403]]) {
      const context = await browser.newContext();
      // The synthetic IdP owns this host-only cookie. The gateway receives the
      // resulting code and verifies the signed token using the normal flow.
      await context.addCookies([{
        name: "fixture_login", value: account, url: issuer, secure: true, httpOnly: true, sameSite: "Lax",
      }]);
      const page = await context.newPage();
      const url = new URL("/preview?tab=oidc", share).href;
      const response = await page.goto(url, { waitUntil: "domcontentloaded" });
      assert.equal(response.status(), status);
      if (status === 200) {
        assert.equal(page.url(), url);
        assert.equal((await response.json()).clientIp, "::1");
      }
      await context.close();
    }
    console.log("Chromium verified the identity-provider callback for two members and the nonmember denial.");
  } finally {
    await browser.close();
  }
}
