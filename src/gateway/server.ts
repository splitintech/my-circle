import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";

import { handleGatewayRequest, type GatewayConfig, type GatewayRequest, type GatewayResponse } from "./handler";

async function collect(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function toGatewayRequest(req: IncomingMessage, body: Buffer): GatewayRequest {
  return {
    method: req.method ?? "GET",
    url: req.url ?? "/",
    headers: req.headers,
    remoteAddress: req.socket.remoteAddress,
    body: body.toString("utf8"),
  };
}

function proxy(res: ServerResponse, target: NonNullable<GatewayResponse["proxy"]>, body: Buffer, onFailure: () => void): void {
  const origin = new URL(target.originUrl);
  const transport = origin.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = transport(
    {
      protocol: origin.protocol,
      hostname: origin.hostname,
      port: origin.port,
      path: target.path,
      method: target.method,
      headers: { ...target.headers, host: origin.host },
    },
    (up) => {
      const headers: IncomingHttpHeaders = { ...up.headers, "cache-control": "private, no-store" };
      if (typeof headers.location === "string") {
        try {
          const redirect = new URL(headers.location, new URL(target.path, origin));
          if (redirect.origin === origin.origin) {
            const path = redirect.href.slice(redirect.origin.length);
            headers.location = path.startsWith("//") ? `/.${path}` : path;
          }
        } catch {
          // Preserve locations the gateway could not resolve.
        }
      }
      res.writeHead(up.statusCode ?? 502, headers);
      up.on("error", () => {
        onFailure();
        res.destroy();
      });
      up.pipe(res);
    },
  );
  upstream.setTimeout(10_000, () => upstream.destroy());
  upstream.on("error", () => {
    onFailure();
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "content-type": "text/plain", "cache-control": "no-store" });
    res.end("Origin unreachable.");
  });
  res.on("close", () => {
    if (!res.writableFinished) upstream.destroy();
  });
  upstream.end(target.method === "GET" || target.method === "HEAD" ? undefined : body);
}

export function createGatewayServer(config: GatewayConfig) {
  return createServer(async (req, res) => {
    try {
      const body = await collect(req);
      const result = await handleGatewayRequest(toGatewayRequest(req, body), config);
      const access = result.access;
      let originFailed = false;
      if (access && config.onAccess) {
        res.once("finish", () => config.onAccess?.({
          ...access, outcome: originFailed ? "origin-unreachable" : access.outcome, status: res.statusCode,
        }));
      }
      if (result.proxy) {
        proxy(res, result.proxy, body, () => { originFailed = true; });
        return;
      }
      const headers = { ...result.headers };
      if (result.setCookie) headers["set-cookie"] = result.setCookie;
      res.writeHead(result.status, headers);
      res.end(result.body);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end("Gateway error.");
    }
  });
}

export function listenGateway(config: GatewayConfig, port: number, host = "127.0.0.1") {
  const server = createGatewayServer(config);
  return new Promise<{ server: ReturnType<typeof createGatewayServer>; url: string }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const actualPort = (server.address() as { port: number }).port;
      const authority = host.includes(":") ? `[${host}]` : host;
      resolve({ server, url: `http://${authority}:${actualPort}` });
    });
  });
}
