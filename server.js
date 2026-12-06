// Defeat the Enemies — game server.
// Serves the game page and relays messages between a room's host (who runs the world)
// and the friends who join it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const page = () => fs.readFileSync(path.join(__dirname, 'index.html'));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(page());
  }
  res.writeHead(302, { Location: '/' }); res.end();
});

const rooms = new Map(); // code -> {host, clients: Map(pid -> ws), next}
const CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => { let c; do { c = ''; for (let i = 0; i < 4; i++) c += CODE_CH[Math.random() * CODE_CH.length | 0]; } while (rooms.has(c)); return c; };
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(typeof o === 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)); };

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 << 20 });
wss.on('connection', ws => {
  ws.isAlive = true; ws.on('pong', () => ws.isAlive = true);
  ws.on('message', (data, isBinary) => {
    const room = ws.room;
    if (isBinary) { // host -> everyone (world snapshots)
      if (room && room.host === ws) for (const c of room.clients.values()) if (c.readyState === 1 && c.bufferedAmount < 2e6) c.send(data, { binary: true });
      return;
    }
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!room) {
      if (m.t === 'host') {
        const code = newCode(), r = { code, host: ws, clients: new Map(), next: 1, open: true };
        rooms.set(code, r); ws.room = r; ws.pid = 0; send(ws, { t: 'room', code });
      } else if (m.t === 'join') {
        const r = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!r) return send(ws, { t: 'err', msg: 'No game with that code. Check the code and try again.' });
        if (!r.open) return send(ws, { t: 'err', msg: 'That game has already started.' });
        if (r.clients.size >= 11) return send(ws, { t: 'err', msg: 'That game is full (12 players max).' });
        const pid = r.next++; ws.room = r; ws.pid = pid; r.clients.set(pid, ws);
        send(ws, { t: 'joined', pid, code: r.code });
        send(r.host, { t: 'join', pid, name: String(m.name || 'Player').slice(0, 24) });
      }
      return;
    }
    if (room.host === ws) {
      if (m.t === 'lock') { room.open = !!m.open; return; }
      if (m.t === 'kick' && room.clients.has(m.pid)) { send(room.clients.get(m.pid), { t: 'err', msg: m.msg || 'Removed from game.' }); room.clients.get(m.pid).close(); return; }
      if (m.to != null) send(room.clients.get(m.to), data.toString());
      else for (const c of room.clients.values()) send(c, data.toString());
    } else {
      m.pid = ws.pid; send(room.host, m); // client -> host, tagged with who sent it
    }
  });
  ws.on('close', () => {
    const r = ws.room; if (!r) return;
    if (r.host === ws) {
      for (const c of r.clients.values()) { send(c, { t: 'end', msg: 'The host left the game.' }); c.room = null; }
      rooms.delete(r.code);
    } else { r.clients.delete(ws.pid); send(r.host, { t: 'leave', pid: ws.pid }); }
  });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 30000);

server.listen(PORT, () => console.log('Defeat the Enemies running on port ' + PORT));
