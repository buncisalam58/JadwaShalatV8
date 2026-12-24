// Peniru lingkungan Cloudflare Workers (Durable Objects + WebSocket) di Node 22, hanya untuk pengujian lokal.
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import crypto2 from 'node:crypto';

// ---- Response status 101 + properti webSocket
const OrigResponse = globalThis.Response;
globalThis.Response = class extends OrigResponse {
  constructor(body, init) {
    if (init && init.status === 101) { super(null, { status: 200 }); Object.defineProperty(this, 'status', { value: 101 }); this.webSocket = init.webSocket; }
    else super(body, init);
  }
};
globalThis.Response.json = OrigResponse.json.bind(OrigResponse);
globalThis.Response.redirect = OrigResponse.redirect.bind(OrigResponse);

// ---- WebSocket pair
class MockSocket {
  constructor() { this.peer = null; this.readyState = 1; this.onrecv = null; this.onclosed = null; this.auto = null; }
  send(d) { if (this.readyState !== 1) throw new Error('socket tertutup'); queueMicrotask(() => this.peer.onrecv && this.peer.onrecv(d)); }
  close(code = 1000, reason = '') {
    if (this.readyState !== 1) return; this.readyState = 3;
    queueMicrotask(() => { if (this.onclosed) this.onclosed(code, reason); if (this.peer.readyState === 1) { this.peer.readyState = 3; if (this.peer.onclosed) this.peer.onclosed(code, reason); } });
  }
}
globalThis.WebSocketPair = class { constructor() { const a = new MockSocket(), b = new MockSocket(); a.peer = b; b.peer = a; this[0] = a; this[1] = b; } };
globalThis.WebSocketRequestResponsePair = class { constructor(req, res) { this.request = req; this.response = res; } };

// ---- Durable Object namespace
function makeState(db, dobj) {
  const kv = new Map(); const sockets = new Set(); let auto = null;
  const state = {
    storage: {
      sql: {
        exec(q, ...p) {
          const params = p.map((x) => (x === undefined ? null : x));
          const st = db.prepare(q);
          if (/^\s*(SELECT|WITH)/i.test(q)) { const rows = st.all(...params); return { toArray: () => rows }; }
          st.run(...params); return { toArray: () => [] };
        },
      },
      async get(k) { return kv.get(k); }, async put(k, v) { kv.set(k, v); },
    },
    blockConcurrencyWhile: async (fn) => fn(),
    acceptWebSocket(ws) {
      sockets.add(ws);
      ws.onrecv = (d) => {
        if (auto && typeof d === 'string' && d === auto.request) { ws.send(auto.response); return; }
        Promise.resolve(dobj.webSocketMessage(ws, d)).catch((e) => console.log('ws msg err', e));
      };
      ws.onclosed = (c, r) => { sockets.delete(ws); Promise.resolve(dobj.webSocketClose && dobj.webSocketClose(ws, c, r, true)).catch(() => { }); };
    },
    getWebSockets: () => [...sockets].filter((s) => s.readyState === 1),
    setWebSocketAutoResponse(p) { auto = p; },
  };
  return state;
}
export function makeNamespace(Cls, env) {
  const inst = new Map();
  return {
    idFromName: (n) => n,
    get(id) {
      return {
        async fetch(u, init) {
          if (!inst.has(id)) { const db = new DatabaseSync(':memory:'); const holder = {}; const st = makeState(db, holder); const o = new Cls(st, env); holder.webSocketMessage = (...a) => o.webSocketMessage(...a); holder.webSocketClose = (...a) => o.webSocketClose && o.webSocketClose(...a); inst.set(id, o); }
          const o = inst.get(id);
          let req;
          if (u instanceof Request) req = u;
          else if (init instanceof Request) { req = new Request(u, init); req.headers.get = (k) => init.headers.get(k); }
          else { init = { ...(init || {}) }; if (init.body && typeof init.body === 'object' && typeof init.body.getReader === 'function') init.duplex = 'half'; req = new Request(u, init); }
          return o.fetch(req);
        },
      };
    },
    _inst: inst,
  };
}

export async function makeWorker(extraEnv = {}) {
  const { default: worker, Hub, Relay } = await import('../src/index.js');
  const env = { PEPPER: 'pepper-untuk-uji-minimal-16-karakter', SETUP_KEY: 'kunci-setup-uji', ...extraEnv };
  env.HUB = makeNamespace(Hub, env); env.RELAY = makeNamespace(Relay, env);
  const ctx = { waitUntil: (p) => { Promise.resolve(p).catch(() => { }); } };
  return { env, fetch: (req) => worker.fetch(req, env, ctx) };
}

// ---- server HTTP + jembatan WebSocket (RFC 6455 minimal)
function wsFrame(op, payload) {
  const len = payload.length; let h;
  if (len < 126) h = Buffer.from([0x80 | op, len]);
  else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(len, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([h, payload]);
}
export function startServer(worker, port) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = `http://${req.headers.host}${req.url}`;
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const headers = { ...req.headers }; headers['cf-connecting-ip'] = req.headers['x-test-ip'] || '203.0.113.7';
      const r = new Request(url, { method: req.method, headers, body: hasBody ? req : undefined, duplex: 'half' });
      const resp = await worker.fetch(r);
      const h = {}; for (const [k, v] of resp.headers) if (k !== 'set-cookie') h[k] = v;
      const sc = resp.headers.getSetCookie ? resp.headers.getSetCookie() : []; if (sc.length) h['set-cookie'] = sc;
      res.writeHead(resp.status, h);
      if (!resp.body) { res.end(); return; }
      const reader = resp.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; if (!res.write(value)) await new Promise((ok) => res.once('drain', ok)); }
      res.end();
    } catch (e) { console.log('server err', e && e.stack || e); if (!res.headersSent) res.writeHead(500); res.end('err'); }
  });
  server.on('upgrade', async (req, socket) => {
    try {
      const url = `http://${req.headers.host}${req.url}`;
      const r = new Request(url, { method: 'GET', headers: { ...req.headers, 'cf-connecting-ip': '203.0.113.9' } });
      const og = r.headers.get.bind(r.headers); r.headers.get = (k) => (String(k).toLowerCase() === 'upgrade' ? 'websocket' : og(k)); // undici ikut membuang header Upgrade
      const resp = await worker.fetch(r);
      if (resp.status !== 101) { socket.write(`HTTP/1.1 ${resp.status} X\r\nConnection: close\r\n\r\n`); socket.destroy(); return; }
      const accept = crypto2.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const ms = resp.webSocket; let buf = Buffer.alloc(0), frag = [];
      ms.onrecv = (d) => { if (socket.destroyed) return; socket.write(typeof d === 'string' ? wsFrame(1, Buffer.from(d)) : wsFrame(2, Buffer.from(d))); };
      ms.onclosed = () => { try { socket.write(wsFrame(8, Buffer.from([0x03, 0xe8]))); } catch (e) { } socket.end(); };
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 2) return;
          const op = buf[0] & 15, fin = (buf[0] & 128) !== 0, masked = (buf[1] & 128) !== 0; let len = buf[1] & 127, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + (masked ? 4 : 0) + len) return;
          let payload = buf.subarray(off + (masked ? 4 : 0), off + (masked ? 4 : 0) + len);
          if (masked) { const m = buf.subarray(off, off + 4); payload = Buffer.from(payload.map((b, i) => b ^ m[i % 4])); }
          buf = buf.subarray(off + (masked ? 4 : 0) + len);
          if (op === 8) { socket.end(); ms.close(1000, ''); return; }
          if (op === 9) { socket.write(wsFrame(10, payload)); continue; }
          if (op === 10) continue;
          if (op === 0 || op === 1 || op === 2) {
            frag.push({ op: op || frag[0].op, payload }); if (!fin) continue;
            const first = frag[0].op; const all = Buffer.concat(frag.map((f) => f.payload)); frag = [];
            const data = first === 1 ? all.toString('utf8') : all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
            ms.send(data);
          }
        }
      });
      socket.on('close', () => ms.close(1001, 'putus'));
      socket.on('error', () => ms.close(1006, 'error'));
    } catch (e) { console.log('upgrade err', e); socket.destroy(); }
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}
