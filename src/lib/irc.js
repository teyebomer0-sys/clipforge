'use strict';
/*
  irc.js - Twitch anonim IRC istemcisi (justinfan, anahtar gerekmez)
  - tek baglanti, birden fazla kanala JOIN
  - PING/PONG, otomatik reconnect (exponential backoff)
  - olaylar: msg {channel,user,text,ts}, join, part, connected, reconnect
*/
const net = require('net');
const { EventEmitter } = require('events');

class TwitchIrc extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.host = opts.host || 'irc.chat.twitch.tv';
    this.port = opts.port || 6667;
    this.nick = opts.nick || `justinfan${Math.floor(10000 + Math.random() * 80000)}`;
    this.channels = new Set((opts.channels || []).map(normalize));
    this.sock = null;
    this.buf = '';
    this.connected = false;
    this.stopped = false;
    this.retry = 0;
    this.reconnectDelayMs = opts.reconnectDelayMs || 2000;
    this.maxDelayMs = opts.maxDelayMs || 60000;
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  _connect() {
    if (this.stopped) return;
    this.sock = net.createConnection({ host: this.host, port: this.port }, () => {
      this.connected = true;
      this.retry = 0;
      this.buf = '';
      this.sock.write(`NICK ${this.nick}\r\n`);
      for (const c of this.channels) this.sock.write(`JOIN ${c}\r\n`);
      this.emit('connected');
    });
    this.sock.setEncoding('utf8');
    this.sock.on('data', (d) => this._onData(d));
    this.sock.on('error', (e) => this.emit('error', e));
    this.sock.on('close', () => {
      const was = this.connected;
      this.connected = false;
      if (was) this.emit('disconnected');
      if (this.stopped) return;
      this.retry++;
      const delay = Math.min(this.maxDelayMs, this.reconnectDelayMs * 2 ** Math.min(this.retry, 5));
      this.emit('reconnecting', { retry: this.retry, delay });
      setTimeout(() => this._connect(), delay);
    });
  }

  _onData(data) {
    this.buf += data;
    let idx;
    while ((idx = this.buf.indexOf('\r\n')) !== -1) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      this._onLine(line);
    }
  }

  _onLine(line) {
    if (!line) return;
    if (line.startsWith('PING')) { this.sock.write('PONG :tmi.twitch.tv\r\n'); return; }
    // :user!user@user.tmi.twitch.tv PRIVMSG #kanal :mesaj
    const m = /^:([^!]+)![^ ]+ PRIVMSG (#([^ ]+)) :(.*)$/.exec(line);
    if (m) {
      this.emit('msg', {
        user: m[1],
        channel: m[3].toLowerCase(),
        text: m[4],
        ts: Date.now(),
        emotes: countEmotes(m[4]),
      });
      return;
    }
    if (line.includes(' 001 ')) this.emit('ready');
    if (line.includes(' JOIN ')) this.emit('join', line);
  }

  join(ch) {
    const c = normalize(ch);
    if (this.channels.has(c)) return false;
    this.channels.add(c);
    if (this.connected) this.sock.write(`JOIN ${c}\r\n`);
    return true;
  }

  part(ch) {
    const c = normalize(ch);
    if (!this.channels.has(c)) return false;
    this.channels.delete(c);
    if (this.connected) this.sock.write(`PART ${c}\r\n`);
    return true;
  }

  stop() {
    this.stopped = true;
    if (this.sock) { try { this.sock.destroy(); } catch (_) {} }
    this.connected = false;
  }
}

function normalize(ch) {
  return '#' + String(ch).replace(/^#/, '').toLowerCase();
}

function countEmotes(text) {
  // Twitch emote kodlari: 3+ harf/buyuk-harf-karma desenler kabaca sayilir (L0 icin yeterli)
  const m = text.match(/[A-Z][a-z]+[A-Z][A-Za-z]*|[A-Z]{3,}/g);
  return m ? m.length : 0;
}

module.exports = { TwitchIrc, normalize, countEmotes };
