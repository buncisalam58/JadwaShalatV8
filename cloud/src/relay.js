// Relay: satu Durable Object per TV. TV menyambung lewat WebSocket; permintaan dari admin
// diteruskan ke TV (yang menjalankannya ke server lokal 127.0.0.1) dan jawabannya dialirkan balik.
// Bingkai biner: [4 byte panjang header][header JSON UTF-8][isi]
const enc = new TextEncoder();
const dec = new TextDecoder();
const CHUNK = 192 * 1024;
const FIRST_BYTE_MS = 30000, IDLE_MS = 60000;

export function pack(head, body) {
  const h = enc.encode(JSON.stringify(head));
  const b = body || new Uint8Array(0);
  const out = new Uint8Array(4 + h.length + b.length);
  new DataView(out.buffer).setUint32(0, h.length);
  out.set(h, 4); out.set(b, 4 + h.length);
  return out;
}
export function unpack(buf) {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const n = new DataView(u.buffer, u.byteOffset, u.byteLength).getUint32(0);
  return { head: JSON.parse(dec.decode(u.subarray(4, 4 + n))), body: u.subarray(4 + n) };
}
const json = (o, status = 200) => Response.json(o, { status });

export class Relay {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.pending = new Map();
    if (typeof WebSocketRequestResponsePair !== 'undefined') {
      state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') return this.accept(request);
    if (url.pathname === '/status') return this.status();
    if (url.pathname === '/kick') { this.closeAll(1008, 'dicabut'); return json({ ok: true }); }
    if (url.pathname === '/proxy') return this.proxy(request);
    return json({ error: 'not found' }, 404);
  }

  online() { return this.state.getWebSockets().length > 0; }

  async accept(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'butuh websocket' }, 426);
    this.closeAll(1000, 'sambungan baru');
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    await this.state.storage.put('since', Date.now());
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  closeAll(code, reason) {
    for (const ws of this.state.getWebSockets()) { try { ws.close(code, reason); } catch (e) { /* abaikan */ } }
    this.failAll(502, 'TV terputus');
  }

  async status() {
    const online = this.online();
    return json({
      online,
      since: online ? (await this.state.storage.get('since')) || null : null,
      seen: (await this.state.storage.get('seen')) || null,
      info: (await this.state.storage.get('info')) || null,
    });
  }

  // ---------- pesan dari TV ----------
  async webSocketMessage(ws, msg) {
    if (typeof msg === 'string') return; // 'ping' dijawab otomatis
    let f;
    try { f = unpack(msg); } catch (e) { return; }
    const h = f.head;
    if (h.t === 'hello' || h.t === 'info') {
      await this.state.storage.put('info', { ...h.info, at: Date.now() });
      await this.state.storage.put('seen', Date.now());
      return;
    }
    const e = this.pending.get(h.id);
    if (!e) return;
    this.touch(e);
    if (h.t === 'res') {
      if (!e.headSent) { e.headSent = true; e.head.resolve({ status: h.s || 502, headers: h.h || {} }); }
      if (f.body.length) { const chunk = f.body.slice(); e.chain = e.chain.then(() => e.writer.write(chunk)).catch(() => { }); }
      if (h.last) this.finish(h.id);
    } else if (h.t === 'err') {
      if (!e.headSent) { e.headSent = true; e.head.resolve({ status: h.s || 502, headers: { 'content-type': 'application/json' }, err: h.msg || 'Kesalahan di TV' }); }
      this.finish(h.id, true);
    }
  }
  async webSocketClose(ws) {
    await this.state.storage.put('seen', Date.now());
    this.failAll(502, 'TV terputus', ws);
  }
  async webSocketError(ws) { await this.webSocketClose(ws); }

  // ---------- permintaan dari admin ----------
  async proxy(request) {
    const socks = this.state.getWebSockets();
    if (!socks.length) return json({ error: 'TV sedang offline' }, 503);
    const ws = socks[0];
    const id = crypto.randomUUID().slice(0, 8);
    const h = JSON.parse(request.headers.get('X-Relay') || '{}'); // {m, p, h:{...}}
    let ts = new TransformStream();
    const e = { writer: ts.writable.getWriter(), chain: Promise.resolve(), head: deferred(), headSent: false, timer: null, ws };
    this.pending.set(id, e);
    this.touch(e, FIRST_BYTE_MS);
    try {
      // kirim isi permintaan per potongan
      let seq = 0;
      const send = (last, body) => ws.send(pack({ t: 'req', id, m: h.m, p: h.p, h: h.h || {}, seq: seq++, last }, body));
      if (request.body) {
        const reader = request.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (let i = 0; i < value.length; i += CHUNK) send(false, value.subarray(i, i + CHUNK));
          this.touch(e, FIRST_BYTE_MS);
        }
      }
      send(true, new Uint8Array(0));
    } catch (err) {
      this.finish(id, true);
      return json({ error: 'Gagal mengirim ke TV' }, 502);
    }
    const head = await e.head.promise;
    if (head.err) return json({ error: head.err }, head.status);
    return new Response(ts.readable, { status: head.status, headers: head.headers });
  }

  touch(e, ms = IDLE_MS) {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      for (const [id, x] of this.pending) if (x === e) {
        try { x.ws.send(pack({ t: 'cancel', id })); } catch (err) { /* abaikan */ }
        if (!x.headSent) { x.headSent = true; x.head.resolve({ status: 504, headers: { 'content-type': 'application/json' }, err: 'TV tidak menjawab' }); }
        this.finish(id, true);
      }
    }, ms);
  }
  finish(id, abort = false) {
    const e = this.pending.get(id); if (!e) return;
    this.pending.delete(id); clearTimeout(e.timer);
    e.chain = e.chain.then(() => (abort ? e.writer.abort('dibatalkan') : e.writer.close())).catch(() => { });
  }
  failAll(status, msg, ws) {
    for (const [id, e] of [...this.pending]) {
      if (ws && e.ws !== ws) continue;
      if (!e.headSent) { e.headSent = true; e.head.resolve({ status, headers: { 'content-type': 'application/json' }, err: msg }); }
      this.finish(id, true);
    }
  }
}

function deferred() {
  let resolve; const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
