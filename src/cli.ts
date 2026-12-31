import { homedir } from "node:os";
import { join } from "node:path";

import { shareUrl } from "./core/label";
import { codeRelay } from "./identity/code-relay";
import { EmailCodeIdentity, OidcIdentity, directoryFromJson } from "./identity/index";
import { mintShare } from "./server";
import { FileGroupStore, FileShareStore, defaultDataPaths } from "./store/file";
import { listenGateway } from "./gateway/server";
import { readFileSync } from "node:fs";

function dataDir(): string {
  return process.env.GROUP_SHARE_DATA_DIR ?? join(homedir(), ".config", "group-share");
}

function stores() {
  const paths = defaultDataPaths(dataDir());
  return {
    groups: new FileGroupStore(paths.groups),
    shares: new FileShareStore(paths.shares),
  };
}

function arg(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
}

function publicPort(): number | undefined {
  const value = process.env.GROUP_SHARE_PUBLIC_PORT;
  if (!value) return undefined;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error("GROUP_SHARE_PUBLIC_PORT must be an integer from 1 to 65535.");
  }
  return port;
}

async function identityProvider(secret: string, groups: FileGroupStore) {
  const kind = process.env.GROUP_SHARE_IDENTITY ?? "email-code";
  if (kind === "oidc") {
    const issuer = process.env.GROUP_SHARE_OIDC_ISSUER;
    const clientId = process.env.GROUP_SHARE_OIDC_CLIENT_ID;
    const clientSecret = process.env.GROUP_SHARE_OIDC_CLIENT_SECRET;
    if (!issuer || !clientId || !clientSecret) {
      throw new Error("OIDC requires GROUP_SHARE_OIDC_ISSUER, GROUP_SHARE_OIDC_CLIENT_ID and GROUP_SHARE_OIDC_CLIENT_SECRET.");
    }
    if (process.env.GROUP_SHARE_SECURE === "0") throw new Error("CLI OIDC requires a public HTTPS endpoint.");
    return OidcIdentity.discover({ issuer, clientId, clientSecret, secret });
  }
  if (kind !== "email-code") throw new Error("GROUP_SHARE_IDENTITY must be email-code or oidc.");
  const directoryPath = process.env.GROUP_SHARE_DIRECTORY;
  return new EmailCodeIdentity({
    secret,
    directory: directoryPath ? directoryFromJson(readFileSync(directoryPath, "utf8")) : [],
    isKnown: async (email) => {
      const all = await groups.list();
      return all.some((group) => group.members.includes(email));
    },
    deliverCode: codeRelay(process.env.GROUP_SHARE_DELIVERY_URL, process.env.GROUP_SHARE_DELIVERY_TOKEN),
  });
}

function usage(): string {
  return `group-share — private share subdomains

Usage:
  group-share serve
  group-share groups add <groupId> <email>
  group-share allow <groupId> <cidr>
  group-share share --group <groupId> --origin <url> [--ttl <seconds>]
  group-share revoke <label>

Admin UI is the parent host (or http://127.0.0.1:PORT). Recipients open the minted subdomain.
`;
}

async function main(argv = process.argv.slice(2)): Promise<number> {
  const command = argv[0];
  const { groups, shares } = stores();

  if (command === "groups" && argv[1] === "add") {
    const groupId = argv[2];
    const email = argv[3];
    if (!groupId || !email) {
      process.stderr.write(usage());
      return 1;
    }
    const existing = await groups.get(groupId);
    if (!existing) await groups.put({ groupId, members: [], cidrs: [] });
    const group = await groups.addMember(groupId, email);
    process.stdout.write(`${group.groupId} members: ${group.members.join(", ")}\n`);
    return 0;
  }

  if (command === "allow") {
    const groupId = argv[1];
    const cidr = argv[2];
    if (!groupId || !cidr) {
      process.stderr.write(usage());
      return 1;
    }
    const existing = await groups.get(groupId);
    if (!existing) await groups.put({ groupId, members: [], cidrs: [] });
    const group = await groups.addCidr(groupId, cidr);
    process.stdout.write(`${group.groupId} cidrs: ${group.cidrs.join(", ")}\n`);
    return 0;
  }

  if (command === "share") {
    const groupId = arg("--group", argv);
    const originUrl = arg("--origin", argv);
    if (!groupId || !originUrl) {
      process.stderr.write(usage());
      return 1;
    }
    const ttl = Number(arg("--ttl", argv));
    const expiresAt = argv.includes("--ttl") ? Date.now() + ttl * 1000 : null;
    if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || ttl <= 0)) {
      throw new Error("--ttl requires a positive duration in seconds.");
    }
    const port = publicPort();
    const share = await mintShare({ groups, shares }, { groupId, originUrl, expiresAt });
    const base = process.env.GROUP_SHARE_BASE_DOMAIN ?? "share.example.test";
    const protocol = process.env.GROUP_SHARE_SECURE === "0" ? "http" : "https";
    process.stdout.write(`${shareUrl(share.label, base, protocol, port)}\n`);
    return 0;
  }

  if (command === "revoke") {
    const label = argv[1];
    if (!label) {
      process.stderr.write(usage());
      return 1;
    }
    const share = await shares.revoke(label, Date.now());
    process.stdout.write(`revoked ${share.label}\n`);
    return 0;
  }

  if (command === "serve") {
    const secret = process.env.GROUP_SHARE_SECRET;
    if (!secret) {
      process.stderr.write("GROUP_SHARE_SECRET is required.\n");
      return 1;
    }
    const baseDomain = process.env.GROUP_SHARE_BASE_DOMAIN ?? "share.example.test";
    const port = Number(process.env.GROUP_SHARE_PORT ?? 8787);
    const host = process.env.GROUP_SHARE_HOST ?? "127.0.0.1";
    const trustedProxies = (process.env.GROUP_SHARE_TRUSTED_PROXIES ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const defaultCidrs = (process.env.GROUP_SHARE_DEFAULT_CIDRS ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const portForLinks = publicPort();
    const identity = await identityProvider(secret, groups);
    const { url } = await listenGateway(
      {
        baseDomain,
        secret,
        shares,
        groups,
        identity,
        trustedProxies,
        defaultCidrs,
        publicPort: portForLinks,
        onAccess: process.env.GROUP_SHARE_ACCESS_LOG === "1" ? (event) => {
          process.stderr.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`);
        } : undefined,
        secureCookies: process.env.GROUP_SHARE_SECURE !== "0",
        operatorToken: process.env.GROUP_SHARE_OPERATOR_TOKEN || secret,
      },
      port,
      host,
    );
    process.stderr.write(`group-share listening on ${url} for *.${baseDomain}\n`);
    return new Promise(() => undefined);
  }

  process.stderr.write(usage());
  return command ? 1 : 0;
}

export { main };
