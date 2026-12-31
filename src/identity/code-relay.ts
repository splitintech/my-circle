type Delivery = { email: string; label: string; code: string };

export function codeRelay(endpoint?: string, token?: string): (delivery: Delivery) => Promise<void> {
  const url = endpoint ? new URL(endpoint) : undefined;
  if (url) {
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.hash || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
      throw new Error("GROUP_SHARE_DELIVERY_URL requires HTTPS or loopback HTTP and cannot contain credentials or a fragment.");
    }
  }
  return async (delivery) => {
    if (!url) throw new Error("Email delivery is not configured.");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(url, {
      method: "POST", headers, body: JSON.stringify(delivery), redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("The email relay rejected the delivery.");
  };
}
