'use strict';
/*
  watcher.js - MOTOR 1: 7/24 yayin gozucusu
  - Twitch: tek IRC baglantisi, tum kanallara JOIN (ucretsiz, anahtarsiz)
  - YouTube: canli kanallari poll (YOUTUBE_API_KEY varsa, kota dostu)
  - L0 metrics.evaluate() her tick -> z-score hizlanma
  - hizlanma -> L1 scorer (heuristik / Groq) -> esik >= 70 -> SQLite kuyruk
*/
const { EventEmitter } = require('events');
const { TwitchIrc } = require('./irc');
const { ChannelMetrics } = require('./metrics');
const { scoreCandidate } = require('./scorer');
const { loadStreamers, settings, log } = require('./util');

class Watcher extends EventEmitter {
  constructor({ env, queue, tickMs = 2000, injectClock }) {
    super();
    this.env = env;
    this.queue = queue;
    this.settings = settings();
    this.tickMs = tickMs;
    this.injectClock = injectClock;
    this.irc = null;
    this.states = new Map(); // "platform:kanal" -> {metrics, chat:[], lastYtPoll}
    this.timer = null;
    this.running = false;
    this.ytTimer = null;
    this.ytQueue = [];
    this.stats = { triggers: 0, scored: 0, queued: 0, llmCalls: 0 };
  }

  _state(key, opts) {
    let s = this.states.get(key);
    if (!s) {
      s = {
        metrics: new ChannelMetrics({
          ...this.settings,
          ...(this.injectClock ? { now: this.injectClock } : {}),
        }),
        chat: [],
        lastYtPoll: 0,
        busy: false,
      };
      this.states.set(key, s);
    }
    return s;
  }

  _channels() {
    const cfg = loadStreamers();
    const trList = (this.settings.trChannels || []).map((s) => String(s).toLowerCase());
    const trOnly = this.settings.trOnly === true;
    return (cfg.channels || []).filter((c) => {
      if (c.permission === 'denied') return false; // denied = sadece izleme degil, hic katilmiyoruz
      // trOnly: sadece TR listesindeki kanallar dinlenir (yabanci kanal kuyruga giremez)
      if (trOnly && c.platform === 'twitch') return trList.includes(String(c.login || '').toLowerCase());
      if (trOnly && c.platform === 'youtube') return c.manual === true;
      return true;
    });
  }

  start() {
    if (this.running) return;
    this.running = true;
    const tw = this._channels().filter((c) => c.platform === 'twitch');
    this.irc = new TwitchIrc({ channels: tw.map((c) => c.login) });
    this.irc.on('msg', (m) => this._onTwitchMsg(m));
    this.irc.on('connected', () => log('watcher', `IRC baglandi, ${tw.length} twitch kanali join`));
    this.irc.on('reconnecting', (r) => log('watcher', `IRC yeniden baglaniyor #${r.retry} (${r.delay}ms)`));
    this.irc.on('error', (e) => log('watcher', `IRC hata: ${e.message}`));
    this.irc.start();

    // YT canli kanallarini periyodik yenile (sayfa acilisinda)
    this._refreshYoutubeTargets();

    this.timer = setInterval(() => this._tick(), this.tickMs);
    this.ytTimer = setInterval(() => this._refreshYoutubeTargets(), 5 * 60 * 1000);
    log('watcher', `MOTOR 1 basladi (tick=${this.tickMs}ms)`);
  }

  _refreshYoutubeTargets() {
    const yt = this._channels().filter((c) => c.platform === 'youtube');
    if (!yt.length || !this.env.YOUTUBE_API_KEY) return;
    this.ytQueue = yt.slice(0, this.settings.maxConcurrentYtPolls);
  }

  async _onTwitchMsg(m) {
    const key = `twitch:${m.channel}`;
    const s = this._state(key);
    const msg = { user: m.user, text: m.text, emotes: m.emotes, ts: m.ts };
    s.metrics.push(msg);
    s.chat.push(msg);
    if (s.chat.length > 120) s.chat.splice(0, s.chat.length - 120);
  }

  // --- YouTube Live chat poll (kota: sadece canli hedefler, 15sn aralik) ---
  async _pollYoutube() {
    for (const ch of this.ytQueue) {
      if (!ch.videoId) continue;
      const key = `youtube:${ch.login}`;
      const s = this._state(key);
      const now = Date.now();
      if (now - s.lastYtPoll < this.settings.ytPollIntervalSec * 1000) continue;
      s.lastYtPoll = now;
      try {
        const url = `https://www.googleapis.com/youtube/v3/liveChat/messages?liveChatId=${ch.liveChatId || ''}&part=authorDetails,snippet&maxResults=200&key=${this.env.YOUTUBE_API_KEY}`;
        // liveChatId lazim - once videos.list ile al
        if (!ch.liveChatId) {
          const vurl = `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${ch.videoId}&key=${this.env.YOUTUBE_API_KEY}`;
          const vr = await fetch(vurl, { signal: AbortSignal.timeout(8000) });
          const vj = await vr.json();
          ch.liveChatId = vj.items?.[0]?.liveStreamingDetails?.liveChatId || null;
          if (!ch.liveChatId) continue;
        }
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) continue;
        const j = await res.json();
        for (const it of j.items || []) {
          const msg = {
            user: it.authorDetails?.displayName || '?',
            text: it.snippet?.displayMessage || '',
            emotes: 0,
            ts: Date.parse(it.snippet?.publishedAt) || Date.now(),
          };
          s.metrics.push(msg);
          s.chat.push(msg);
        }
        if (s.chat.length > 120) s.chat.splice(0, s.chat.length - 120);
      } catch (_) { /* gecici hata yut */ }
    }
  }

  async _tick() {
    if (this.running && this.env.YOUTUBE_API_KEY && this.ytQueue.length) {
      this._pollYoutube(); // fire & forget
    }
    for (const [key, s] of this.states) {
      if (s.busy) continue;
      let st;
      try { st = s.metrics.evaluate(); } catch (_) { continue; }
      if (!st.trigger) continue;
      this.stats.triggers++;
      s.busy = true;
      const [platform, channel] = key.split(':');
      const chat = s.metrics.snapshotChat(s.chat);
      (async () => {
        try {
          const sc = await scoreCandidate({
            channel, metrics: st, chat,
            settings: this.settings, env: this.env,
          });
          this.stats.scored++;
          if (sc.method === 'llm') this.stats.llmCalls++;
          if (sc.score >= this.settings.scoreThreshold) {
            this.queue.addCandidate({
              platform, channel, score: sc.score, reason: sc.reason,
              metrics: st, chatExcerpt: chat,
            });
            this.stats.queued++;
            log('watcher', `KUYRUK: ${key} skor=${sc.score} (${sc.method}) z=${st.z}`);
            this.emit('candidate', { key, score: sc.score, reason: sc.reason });
          } else {
            log('watcher', `reddedildi: ${key} skor=${sc.score} < ${this.settings.scoreThreshold}`);
          }
        } catch (e) {
          log('watcher', `skor hatasi ${key}: ${e.message}`);
        } finally {
          s.busy = false;
        }
      })();
    }
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.ytTimer) clearInterval(this.ytTimer);
    if (this.irc) this.irc.stop();
    log('watcher', `MOTOR 1 durdu. istatistik: ${JSON.stringify(this.stats)}`);
  }
}

module.exports = { Watcher };
