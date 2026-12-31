import type { Identity } from "../core/types";

export interface IdentityProvider {
  kind: "email-code" | "oidc";
  start(input: {
    label: string;
    next: string;
    method: string;
    body: URLSearchParams;
    query: URLSearchParams;
    redirectUri?: string;
    callback?: boolean;
    flowCookie?: string;
  }): Promise<IdentityStartResult>;
  callbackLabel?(query: URLSearchParams): string | null;
}

export type IdentityStartResult =
  | { type: "html"; status: number; body: string }
  | { type: "redirect"; location: string; flowCookie?: string }
  | { type: "identity"; identity: Identity; next?: string };
