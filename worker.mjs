import {DurableObject} from "cloudflare:workers";

const noStore = {"Cache-Control": "no-store"};
const failure = (status, code, error, solution) =>
  Response.json({code, error, solution}, {status, headers: noStore});

async function authorized(request, secret) {
  const token = request.headers.get("Authorization")?.match(/^Bearer (.{1,256})$/)?.[1];
  if (!secret || !token) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([token, secret].map(async value =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)))
  ));
  return actual.reduce((difference, byte, i) => difference | (byte ^ expected[i]), 0) === 0;
}


const offline = () => failure(503, "ROUTER_OFFLINE", "FreeLLMAPI is offline.", "Turn on the laptop and open FreeLLMAPI. Studio reconnects automatically.");
const routes = new Set(["/api/draft", "/api/render"]);

export class Laptop extends DurableObject {
  pending = null;

  async fetch(request) {
    const {pathname} = new URL(request.url);
    const socket = this.ctx.getWebSockets()[0];
    if (pathname === "/api/bridge") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, {status: 426});
      if (socket) return new Response(null, {status: 409});
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      return new Response(null, {status: 101, webSocket: pair[0]});
    }
    if (pathname === "/api/status") {
      const state = socket?.deserializeAttachment();
      return Response.json({router: Boolean(state?.ready && Date.now() - state.at < 35_000)}, {headers: noStore});
    }
    const state = socket?.deserializeAttachment();
    if (!state?.ready || Date.now() - state.at >= 35_000) return offline();
    if (this.pending) return failure(409, "STUDIO_BUSY", "Studio is already generating.", "Wait for the current request to finish.");
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, {status: 400});
    let size = 0;
    let raw = "";
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 32_000) {
          await reader.cancel();
          return new Response(null, {status: 413});
        }
        raw += decoder.decode(value, {stream: true});
      }
      const body = JSON.parse(raw + decoder.decode());
      if (!body || typeof body !== "object" || Array.isArray(body)) return new Response(null, {status: 400});
      if (this.pending) return failure(409, "STUDIO_BUSY", "Studio is already generating.", "Wait for the current request to finish.");
      const id = crypto.randomUUID();
      socket.send(JSON.stringify({id, path: pathname, body}));
      return await new Promise(resolve => {
        const timer = setTimeout(() => this.finish(failure(504, "STUDIO_TIMEOUT", "The laptop took too long to reply.", "Check FreeLLMAPI on the laptop and retry.")), 110_000);
        this.pending = {id, resolve, timer};
      });
    } catch {
      return failure(400, "STUDIO_REQUEST", "Studio could not send the request.", "Reload and retry.");
    }
  }

  finish(response) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(response);
  }

  webSocketMessage(socket, message) {
    try {
      if (typeof message !== "string") {
        const bytes = new Uint8Array(message);
        const id = new TextDecoder().decode(bytes.subarray(0, 36));
        if (id !== this.pending?.id || bytes.length < 84) return;
        const duration = new TextDecoder().decode(bytes.subarray(36, 40)).trim();
        this.finish(new Response(bytes.subarray(40), {headers: {
          ...noStore, "Content-Type": "audio/wav", "Content-Disposition": 'attachment; filename="voiceover.wav"',
          "X-Audio-Duration": duration,
        }}));
        return;
      }
      const value = JSON.parse(message);
      if (typeof value.ready === "boolean") {
        socket.serializeAttachment({ready: value.ready, at: Date.now()});
      } else if (value.id === this.pending?.id) {
        this.finish(Response.json(value.body, {status: value.status, headers: noStore}));
      }
    } catch {
      this.finish(failure(502, "BRIDGE_REPLY", "Invalid reply from the laptop.", "Restart the Voice Studio connector."));
    }
  }

  webSocketClose(socket, code, reason) {
    this.finish(offline());
    socket.close(code === 1006 ? 1011 : code, reason);
  }

  webSocketError() {
    this.finish(offline());
  }
}

export default {
  async fetch(request, env) {
    const {pathname} = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const bridge = env.LAPTOP.getByName("private-studio");
    if (pathname === "/api/status" && request.method === "GET") return bridge.fetch(request);
    if (pathname === "/api/bridge") {
      return await authorized(request, env.BRIDGE_TOKEN) ? bridge.fetch(request) : new Response(null, {status: 401});
    }
    if (!routes.has(pathname) || request.method !== "POST") return new Response(null, {status: 404});
    if (!await authorized(request, env.STUDIO_ACCESS_TOKEN)) {
      return failure(401, "STUDIO_LOCKED", "Enter your Studio passphrase.", "Use the passphrase set for the Cloud Studio.");
    }
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") return new Response(null, {status: 415});
    return bridge.fetch(request);
  },
};
