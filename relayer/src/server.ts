/** The HTTP side: `POST /relay` with a call, and `GET /health`. */
import { createServer, type IncomingMessage } from "node:http";
import { readRequest, Refused, type Contracts, type Request } from "./check.ts";
import { RateLimit } from "./limit.ts";

/** A signed takeover is about 6 KB, and a payment about 8 KB. */
const MAX_BODY = 32 * 1024;
const MINUTE = 60_000;

export interface Options {
  contracts: Contracts;
  submit: (request: Request) => Promise<string>;
  /** Set when a proxy in front adds the visitor's address to X-Forwarded-For. */
  trustProxy?: boolean;
  perMinute?: number;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refused(413, "That request is too big.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Refused(400, "That request isn’t JSON.");
  }
}

export function relayServer({ contracts, submit, trustProxy, perMinute = 30 }: Options) {
  // Counted apart, so spending the payment allowance never blocks a freeze.
  const payments = new RateLimit(perMinute, MINUTE);
  const takeovers = new RateLimit(perMinute, MINUTE);
  const sweep = setInterval(() => {
    payments.sweep();
    takeovers.sweep();
  }, MINUTE).unref();

  const visitorOf = (req: IncomingMessage) => {
    // The proxy adds the last address. Earlier ones can be made up.
    const forwarded =
      trustProxy &&
      String(req.headers["x-forwarded-for"] ?? "")
        .split(",")
        .at(-1);
    return (forwarded || "").trim() || req.socket.remoteAddress || "unknown";
  };

  const server = createServer(async (req, res) => {
    // Any site may use it. There are no cookies or logins to protect.
    res.setHeader("Access-Control-Allow-Origin", "*");
    const answer = (status: number, body?: object) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body && JSON.stringify(body));
    };
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "POST");
      return answer(204);
    }
    if (req.method === "GET" && req.url === "/health") return answer(200, { ok: true });
    if (req.method !== "POST" || req.url !== "/relay") {
      return answer(404, { error: "There is nothing here." });
    }
    try {
      const request = readRequest(contracts, await readBody(req));
      if (!(request.urgent ? takeovers : payments).allow(visitorOf(req))) {
        throw new Refused(429, "Too many requests. Wait a minute and try again.");
      }
      answer(200, { hash: await submit(request) });
    } catch (error) {
      if (error instanceof Refused) return answer(error.status, { error: error.message });
      console.error(error);
      answer(502, { error: "The relayer couldn’t reach the network." });
    }
  });
  server.on("close", () => clearInterval(sweep));
  return server;
}
