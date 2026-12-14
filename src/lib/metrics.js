'use strict';
/*
  metrics.js - L0 hizlanma tespiti (saf, model gerektirmez, test edilebilir)
  Fikir: son N saniyedeki mesaj hizi, 5 dakikalik tabana gore kac sigma?
  z >= esik + minimum mesaj = "hizlanma" adayi.
*/

class ChannelMetrics {
  constructor(opts = {}) {
    this.windowSec = opts.windowSec || 10;
    this.baselineSec = opts.baselineSec || 300;
    this.zThreshold = opts.zThreshold || 3;
    this.minMsgForTrigger = opts.minMsgForTrigger || 4;
    this.cooldownSec = opts.cooldownSec || 300;
    this.now = opts.now || (() => Date.now());
    this.buckets = new Map();   // epochSecond -> {count, users:Set, emotes:number}
    this.lastTriggerAt = 0;
    this.total = 0;
  }

  _sec(tsMs) { return Math.floor(tsMs / 1000); }

  push(msg) {
    const ts = msg.ts || this.now();
    const s = this._sec(ts);
    let b = this.buckets.get(s);
    if (!b) { b = { count: 0, users: new Set(), emotes: 0 }; this.buckets.set(s, b); }
    b.count++;
    if (msg.user) b.users.add(msg.user);
    if (msg.emotes) b.emotes += msg.emotes;
    this.total++;
    this._gc(s);
  }

  _gc(currentSec) {
    const keep = Math.max(this.baselineSec, this.windowSec) + 5;
    for (const k of this.buckets.keys()) {
      if (currentSec - k > keep) this.buckets.delete(k);
    }
  }

  _rate(secFrom, secTo) {
    // [secFrom, secTo) araligindaki toplam mesaj / saniye
    let n = 0;
    for (let s = secFrom; s < secTo; s++) {
      const b = this.buckets.get(s);
      if (b) n += b.count;
    }
    return n / Math.max(1, secTo - secFrom);
  }

  _stats() {
    const cur = this._sec(this.now());
    const winFrom = cur - this.windowSec;
    const winCount = (() => { let n = 0; for (let s = winFrom; s < cur; s++) { const b = this.buckets.get(s); if (b) n += b.count; } return n; })();
    const winRate = winCount / this.windowSec;

    // taban: pencerenin disindan baselineSec kadarlik dilim, 10'ar saniyelik parcalar
    const baseFrom = cur - this.baselineSec;
    const parts = [];
    const step = 10;
    for (let s = baseFrom; s < winFrom; s += step) {
      parts.push(this._rate(s, Math.min(s + step, winFrom)));
    }
    const mean = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
    const varc = parts.length > 1
      ? parts.reduce((a, b) => a + (b - mean) ** 2, 0) / (parts.length - 1)
      : 0;
    const std = Math.sqrt(varc);
    const z = winRate - mean <= 0 ? 0 : (winRate - mean) / (std + 0.2); // floor: sessiz kanalda sahte alarm yok

    // benzersiz konusmaci + emote orani (pencere ici)
    const users = new Set(); let emotes = 0;
    for (let s = winFrom; s < cur; s++) {
      const b = this.buckets.get(s);
      if (b) { for (const u of b.users) users.add(u); emotes += b.emotes; }
    }
    return {
      windowCount: winCount,
      winRate: +winRate.toFixed(3),
      baselineRate: +mean.toFixed(3),
      baselineStd: +std.toFixed(3),
      z: +z.toFixed(2),
      uniqueSpeakers: users.size,
      emoteRatio: winCount ? +(emotes / winCount).toFixed(2) : 0,
    };
  }

  // her tick'ta cagrilir; hizlanma varsa anomali dondurur
  evaluate() {
    const st = this._stats();
    const curMs = this.now();
    const inCooldown = (curMs - this.lastTriggerAt) / 1000 < this.cooldownSec;
    const trigger = st.z >= this.zThreshold && st.windowCount >= this.minMsgForTrigger && !inCooldown;
    if (trigger) this.lastTriggerAt = curMs;
    return { ...st, trigger, inCooldown };
  }

  snapshotChat(recentMsgs, limit = 40) {
    return recentMsgs.slice(-limit).map((m) => `${m.user}: ${m.text}`.slice(0, 200));
  }
}

module.exports = { ChannelMetrics };
