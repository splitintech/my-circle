import { createHmac, timingSafeEqual } from "node:crypto";

import * as oauth from "oauth4webapi";

import { normalizeEmail } from "../core/email";
import type { Identity } from "../core/types";
import type { IdentityProvider, IdentityStartResult } from "./types";

const FLOW_TTL_MS = 10 * 60_000;
const MAX_PENDING_FLOWS = 10_000;

export interface OidcOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  jwksEndpoint?: string;
  tokenEndpointAuthMethod?: "client_secret_basic" | "client_secret_post";
  secret: string;
  fetch?: typeof fetch;
}

interface OidcState {
  label: string;
  next: string;
  nonce: string;
  exp: number;
}

interface OidcFlow {
  redirectUri: string;
  verifier: string;
  exp: number;
}

function requestOptions(customFetch?: typeof fetch) {
  return { [oauth.customFetch]: customFetch, signal: AbortSignal.timeout(5000) };
}

export class OidcIdentity implements IdentityProvider {
  readonly kind = "oidc" as const;
  private readonly pending = new Map<string, OidcFlow>();
  private readonly as: oauth.AuthorizationServer;
  private readonly client: oauth.Client;

  constructor(private readonly opts: OidcOptions) {
    this.as = {
      issuer: opts.issuer,
      authorization_endpoint: opts.authorizationEndpoint,
      token_endpoint: opts.tokenEndpoint,
      userinfo_endpoint: opts.userinfoEndpoint,
      jwks_uri: opts.jwksEndpoint,
    };
    this.client = { client_id: opts.clientId };
  }

  static async discover(input: Pick<OidcOptions, "issuer" | "clientId" | "clientSecret" | "secret" | "fetch" | "tokenEndpointAuthMethod">) {
    const issuer = new URL(input.issuer);
    const discovery = await oauth.discoveryRequest(issuer, requestOptions(input.fetch));
    const metadata = await oauth.processDiscoveryResponse(issuer, discovery);
    const { authorization_endpoint, token_endpoint, userinfo_endpoint, jwks_uri } = metadata;
    if (!authorization_endpoint || !token_endpoint || !userinfo_endpoint || !jwks_uri) {
      throw new Error("OIDC discovery must advertise authorization, token, userinfo and JWKS endpoints.");
    }
    for (const endpoint of [authorization_endpoint, token_endpoint, userinfo_endpoint, jwks_uri]) {
      if (new URL(endpoint).protocol !== "https:") throw new Error("OIDC discovery endpoints must use HTTPS.");
    }
    const advertised = metadata.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
    const authMethod = input.tokenEndpointAuthMethod ??
      (advertised.includes("client_secret_basic") ? "client_secret_basic" : "client_secret_post");
    if (!advertised.includes(authMethod)) throw new Error("OIDC provider does not advertise the selected client authentication method.");
    return new OidcIdentity({
      ...input,
      issuer: metadata.issuer,
      authorizationEndpoint: authorization_endpoint,
      tokenEndpoint: token_endpoint,
      userinfoEndpoint: userinfo_endpoint,
      jwksEndpoint: jwks_uri,
      tokenEndpointAuthMethod: authMethod,
    });
  }

  async start(input: Parameters<IdentityProvider["start"]>[0]): Promise<IdentityStartResult> {
    if (input.method !== "GET" || !input.redirectUri) {
      return { type: "html", status: 403, body: "Sign-in failed." };
    }
    if (input.callback) {
      const state = input.query.get("state");
      if (!state || state !== input.flowCookie) return { type: "html", status: 403, body: "Sign-in failed." };
      const result = await this.exchange(input.query, state, input.label);
      if (!result) return { type: "html", status: 403, body: "Sign-in failed." };
      return { type: "identity", ...result };
    }
    const location = await this.authorizationUrl({ ...input, redirectUri: input.redirectUri });
    if (!location) return { type: "html", status: 503, body: "Sign-in temporarily unavailable. Try again later." };
    return { type: "redirect", location, flowCookie: new URL(location).searchParams.get("state") ?? undefined };
  }

  async authorizationUrl(input: { label: string; next: string; redirectUri: string }): Promise<string | null> {
    const now = Date.now();
    for (const [nonce, flow] of this.pending) {
      if (flow.exp > now) break;
      this.pending.delete(nonce);
    }
    if (this.pending.size >= MAX_PENDING_FLOWS) return null;
    const verifier = oauth.generateRandomCodeVerifier();
    const nonce = oauth.generateRandomNonce();
    const exp = now + FLOW_TTL_MS;
    const state = this.signState({ label: input.label, next: input.next, nonce, exp });
    const url = new URL(this.opts.authorizationEndpoint);
    url.searchParams.set("client_id", this.opts.clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", await oauth.calculatePKCECodeChallenge(verifier));
    url.searchParams.set("code_challenge_method", "S256");
    this.pending.set(nonce, { redirectUri: input.redirectUri, verifier, exp });
    return url.toString();
  }

  callbackLabel(query: URLSearchParams): string | null {
    const state = query.get("state");
    const claims = state ? this.verifyState(state) : null;
    return claims && this.pending.has(claims.nonce) ? claims.label : null;
  }

  async complete(input: { code: string; state: string; label: string }): Promise<Identity | null> {
    const query = new URLSearchParams({ code: input.code, state: input.state });
    return (await this.exchange(query, input.state, input.label))?.identity ?? null;
  }

  private async exchange(query: URLSearchParams, state: string, label: string) {
    const claims = this.verifyState(state);
    if (!claims || claims.label !== label) return null;
    const flow = this.pending.get(claims.nonce);
    if (!flow) return null;
    this.pending.delete(claims.nonce);
    try {
      const callback = oauth.validateAuthResponse(this.as, this.client, query, state);
      const clientAuth = this.opts.tokenEndpointAuthMethod === "client_secret_basic"
        ? oauth.ClientSecretBasic(this.opts.clientSecret) : oauth.ClientSecretPost(this.opts.clientSecret);
      const response = await oauth.authorizationCodeGrantRequest(
        this.as, this.client, clientAuth, callback, flow.redirectUri, flow.verifier, requestOptions(this.opts.fetch),
      );
      const tokens = await oauth.processAuthorizationCodeResponse(this.as, this.client, response, {
        expectedNonce: claims.nonce, requireIdToken: true,
      });
      if (this.opts.jwksEndpoint) {
        await oauth.validateApplicationLevelSignature(this.as, response, requestOptions(this.opts.fetch));
      }
      const idToken = oauth.getValidatedIdTokenClaims(tokens);
      if (!idToken) return null;
      const info = await oauth.userInfoRequest(this.as, this.client, tokens.access_token, requestOptions(this.opts.fetch));
      const user = await oauth.processUserInfoResponse(this.as, this.client, idToken.sub, info);
      if (typeof user.email !== "string" || user.email_verified !== true) return null;
      const email = normalizeEmail(user.email);
      return email ? { identity: { email }, next: claims.next } : null;
    } catch {
      return null;
    }
  }

  private signState(state: OidcState): string {
    const payload = Buffer.from(JSON.stringify(state), "utf8").toString("base64url");
    const sig = createHmac("sha256", this.opts.secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }

  private verifyState(token: string): OidcState | null {
    const dot = token.lastIndexOf(".");
    if (dot <= 0) return null;
    const payload = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = createHmac("sha256", this.opts.secret).update(payload).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OidcState;
      if (state.exp <= Date.now()) return null;
      return state;
    } catch {
      return null;
    }
  }
}
