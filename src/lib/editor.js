'use strict';
/*
  editor.js - L2 montaj motoru (v4): trend modlari -> ffmpeg filtergraph
  Ham klibi dikey (1080x1920, <=59sn) komik montaja cevirir.

  v4 (montaj kalitesi):
  - KRITIK: zoompan ifadesi artik kare indeksi (on) uzerinden hesaplaniyor.
    v3'te saniye degeri kare indeksiyle karsilastiriliyordu -> tum punch'lar
    ilk 0.1 saniyede patlayip kayboluyordu (klip duragan gorunuyordu).
  - zoom: yumusak atak + yavas birakma (ani sicrama yok) + tum klip boyunca
    hafif itme (drift) -> hicbir an tamamen duragan degil.
  - punch yogunlugu: az sayida zoom noktasi otomatik olarak mod ritmiyle
    doldurulur (klibin ortasi bos kalmiyor).
  - altyazi temposu: metin sayisi ne olursa olsun klibe esit dagitilir,
    her altyazi ~1.4-3 sn kalir (v3'te 3 altyazi 40 sn'ye yayiliyordu).
  - tipografi: BUYUK HARF, buyuk punto, kalin kontur + golge, pop-in,
    girisi/cikisi yumusak alpha; alt bantta kanal etiketi ile cakismaz.
  - hook: sari zemin + siyah yazi (rozet), ilk saniyelerde dikkat cekiyor.
  - dikey kaynak (zaten 9:16) -> bulanik cerceve yerine tam ekran kaplama.
  - ses: highpass + konusma EQ'su + kompresor + loudnorm + limiter.
  - plan.json cikti klasorune yazilir; panel ayni klibi baska modla yeniden montajlar.
*/
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ffmpegPath, probe } = require('./clipper');
const { log, nowIso } = require('./util');
const { chat: aiChat, available: aiAvailable } = require('./ai-providers');
const { extractAudio, transcribe, cueFromWords } = require('./speech');

const W = 1080, H = 1920;
const FPS = 30;

// --- trend modu tanimlari ---
const MODES = {
  beyinbiyak: {
    label: 'Beyin Biyak (hizli zoom saplamalari)',
    zoomAt: [0.5, 3.2, 6.5, 9.0, 12.0],
    caption: 'wordpop',
    sfx: null,
    eq: 'eq=saturation=1.15:contrast=1.08',
    beat: 1.9,
    punch: 0.16,
  },
  'altyazi-vurus': {
    label: 'Altyazi Vurusu (kelime kelime patlayan caption)',
    zoomAt: [],
    caption: 'beat',
    eq: 'eq=saturation=1.05:contrast=1.05',
    beat: 2.6,
    punch: 0.10,
  },
  'kayip-kamera': {
    label: 'Kayip Kamera (shaky + kayit hissi)',
    zoomAt: [2.0, 7.0],
    caption: 'wordpop',
    eq: 'eq=saturation=0.95:contrast=1.12',
    beat: 3.4,
    punch: 0.13,
    shaky: true,
  },
  'derin-ses': {
    label: 'Derin Ses (ciddi ani abartma)',
    zoomAt: [4.0],
    caption: 'wordpop',
    eq: 'eq=contrast=1.1:saturation=0.9',
    beat: 3.8,
    punch: 0.11,
    deepVoice: true,
  },
  'meme-kesme': {
    label: 'Meme Kesme (ani kesme + punchline)',
    zoomAt: [1.0, 4.5, 8.0, 11.0],
    caption: 'wordpop',
    eq: 'eq=saturation=1.2:contrast=1.1',
    beat: 1.5,
    punch: 0.15,
  },
  'zoom-punch': {
    label: 'Zoom Punch (agresif yakinlasma)',
    zoomAt: [0.8, 2.6, 4.4, 6.2, 8.0],
    caption: 'wordpop',
    eq: 'eq=saturation=1.26:contrast=1.12',
    beat: 2.1,
    punch: 0.22,
  },
  'flash-kesim': {
    label: 'Flash Kesim (beyaz flas + hizli vurus)',
    zoomAt: [1.2, 3.8, 7.2, 10.5],
    caption: 'wordpop',
    eq: 'eq=saturation=1.12:contrast=1.16',
    beat: 2.4,
    punch: 0.18,
    flash: true,
  },
  'vhs-kayit': {
    label: 'VHS Kayit (retro parazit)',
    zoomAt: [2.5, 8.0],
    caption: 'wordpop',
    eq: 'eq=saturation=1.2:contrast=1.1,rgbashift=rh=2:bh=-2,noise=alls=8:allf=t',
    beat: 3.2,
    punch: 0.12,
    grain: true,
  },
};

function escapeDrawtext(t) {
  // NOT: tek tirnak ffmpeg filtre ayristiricisinda tirnagi kapatip grafigi bozuyor
  // ("No such filter: '4.98'"). Bu yuzden tipografik kesme isaretine cevrilir.
  return String(t)
    .replace(/\\/g, '\\\\').replace(/:/g, '\\:')
    .replace(/'/g, '\u2019').replace(/,/g, '\\,').replace(/%/g, '\\%');
}

function pickFont() {
  const cands = ['C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arial.ttf'];
  return cands.find((c) => fs.existsSync(c)) || null;
}

// LLM'den edit plani (Groq) - key yoksa null
async function llmEditPlan({ channel, reason, chat, trendModes, apiKey }) {
  const body = {
    model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    messages: [
      {
        role: 'system',
        content:
          'Sen viral TikTok/Shorts editorusun. Verilen klip icin edit plani cikar. ' +
          'SADECE JSON: {"trend_mode":"' + trendModes.join('|') + '","captions":["<=4 kelime, BUYUK HARF cap killer" x 6-8 adet],' +
          '"zoom_points":[saniye... 4-8 adet, klibin tamamina yay],' +
          '"hook":"ilk 2 saniye metni <=24 karakter, merak uyandirici","title":"<=60 karakter"}. ' +
          'captionlar sirayla anlatilan ani takip etsin, tekrar etmesin. Komik, abartili, trendlere uygun ol.',
      },
      {
        role: 'user',
        content: `Kanal: #${channel}\nAn: ${reason}\nSohbet:\n${chat.slice(0, 20).join('\n')}`,
      },
    ],
    temperature: 0.8,
    max_tokens: 500,
    response_format: { type: 'json_object' },
  };
  const { json: j } = await aiChat(body, { timeoutMs: 15000 });
  return JSON.parse(j.choices?.[0]?.message?.content || '{}');
}

// plansiz yedek plan (key yokken de montaj calisir) - klibin suresine gore caption uretir
function fallbackPlan({ trendModes, channel, duration }) {
  const mode = trendModes[Math.floor(Math.random() * trendModes.length)] || 'beyinbiyak';
  const dur = Math.max(6, Number(duration) || 30);
  const pool = [
    `${channel.toUpperCase()} ANI`,
    'BU NEYDI',
    'CHAT COKTU',
    'IZLE VE INANMA',
    'SANIYE SANIYE',
    'BEKLE BEKLE',
    'OLMAZ BOYLE',
    'SONUNA KADAR IZLE',
  ];
  const need = Math.max(3, Math.min(pool.length, Math.round(dur / 4) + 2));
  const captions = pool.slice().sort(() => Math.random() - 0.5).slice(0, need);
  const zoomPoints = [];
  for (let i = 1; i <= Math.min(6, Math.max(2, Math.round(dur / 6))); i++) {
    zoomPoints.push(Number(((dur / (Math.min(6, Math.max(2, Math.round(dur / 6))) + 1)) * i).toFixed(2)));
  }
  return {
    trend_mode: mode,
    captions,
    zoom_points: zoomPoints,
    hook: 'IZLE VE INANMA'.slice(0, 24),
    title: `${channel} - ani klip`,
    _fallback: true,
  };
}

// caption metnini drawtext icin temizle (emoji/desteklenmeyen karakter fontu patlatir)
function cleanCaption(text0, maxWords = 4) {
  return String(text0)
    // '%' drawtext'te "Stray %" hatasi veriyor (kacis ffmpeg surumunde guvenilir degil)
    .replace(/%/g, '')
    .replace(/[^\x20-\x7E\xC0-\u017F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, maxWords)
    .join(' ');
}

function fontfileSafe(font) {
  return font ? `fontfile='${escapeDrawtext(font)}':` : '';
}

// turkce buyuk harf (i -> İ)
function trUpper(t) {
  try { return String(t).toLocaleUpperCase('tr-TR'); } catch (_) { return String(t).toUpperCase(); }
}

// kanal adina gore kamera profili (settings.camLayouts)
function camProfileFor(settings, channel) {
  const map = (settings && settings.camLayouts) || {};
  // "Kai Cenat Live" -> "kaicenatlive" (bosluk/noktalama yok sayilir, "kaicenat" eslesir)
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const ch = norm(channel);
  if (!ch) return null;
  for (const key of Object.keys(map)) {
    const k = norm(key);
    if (k && ch.includes(k)) return map[key];
  }
  return null;
}

// klibin sesinden gercek cumle altyazisi; basarisizsa null (= altyazi yok)
async function speechCuesFor({ sourceFile, duration, env, lang = 'tr' }) {
  if (!env || !env.GROQ_API_KEY) {
    log('editor', 'konusma altyazisi yok: GROQ_API_KEY tanimli degil -> altyazi eklenmedi');
    return null;
  }
  const audioFile = path.join(path.dirname(sourceFile), 'speech.m4a');
  try {
    await extractAudio({ input: sourceFile, outFile: audioFile, durSec: duration });
    const res = await transcribe({ audioFile, apiKey: env.GROQ_API_KEY, lang });
    const cues = cueFromWords(res.words, {}).filter((c) => c.start < Math.max(1, duration) - 0.15);
    if (!cues.length) {
      log('editor', 'konusma altyazisi yok: transkript bos -> altyazi eklenmedi');
      return null;
    }
    log('editor', `konusma altyazisi: ${cues.length} cumle / ${res.words.length} kelime`);
    return cues;
  } catch (e) {
    log('editor', `konusma altyazisi basarisiz -> altyazi eklenmedi: ${e.message}`);
    return null;
  }
}

// --- zoom noktalari: plan + mod ritmi ile yogunlugu tamamla ---
function planZoomPoints({ points, duration, mode }) {
  const M = MODES[mode] || MODES.beyinbiyak;
  const dur = Math.max(1, Number(duration) || 1);
  const beat = Math.max(1.2, Number(M.beat) || 2.4);
  const target = Math.max(1, Math.min(9, Math.round(dur / beat)));
  const out = [];
  for (const p of (points || [])) {
    const t = Number(p);
    if (Number.isFinite(t) && t > 0.3 && t < dur - 0.2) out.push(Number(t.toFixed(2)));
  }
  for (const p of (M.zoomAt || [])) {
    const t = Number(p);
    if (Number.isFinite(t) && t > 0.3 && t < dur - 0.2 && out.length < target) out.push(Number(t.toFixed(2)));
  }
  // eksik kalan vuruslari esit araliklarla doldur (klibin ortasi bos kalmasin)
  const step = dur / (target + 1);
  for (let i = 1; out.length < target && i <= target; i++) {
    const t = Number((step * i).toFixed(2));
    if (t < 0.4 || t > dur - 0.3) continue;
    if (out.every((x) => Math.abs(x - t) > 0.8)) out.push(t);
  }
  return out.sort((a, b) => a - b).slice(0, 9);
}

// --- zoom ifadesi: yumusak atak/birakma + tum klip boyunca hafif itme ---
// ONEMLI: zoompan ifadesindeki 'on' kare indeksidir; saniyeler FPS ile carpilir.
function buildZoomExpr({ points, duration, punch = 0.15, drift = 0.05 }) {
  const dur = Math.max(1, Number(duration) || 1);
  const totalFrames = Math.max(1, Math.round(dur * FPS));
  const terms = ['1'];
  if (drift > 0 && dur > 2.5) terms.push(`+${drift.toFixed(3)}*min(1\\,on/${totalFrames})`);
  const attack = Math.max(2, Math.round(0.10 * FPS));   // 0.10s yumusak atak
  const decay = Math.max(6, Math.round(0.55 * FPS));    // 0.55s birakma
  for (const p of (points || [])) {
    const sec = Number(p);
    if (!Number.isFinite(sec) || sec < 0.2 || sec >= dur - 0.1) continue;
    const f = Math.round(sec * FPS);
    terms.push(
      `+${punch.toFixed(3)}*clip((on-${f})/${attack}\\,0\\,1)*clip(1-(on-${f})/${attack + decay}\\,0\\,1)`
    );
  }
  return terms.join('');
}

// altyazilari klibe esit dagit: her caption ~1.4-3.0 sn kalir, aralarda nefes payi
function captionEvents({ captions, duration, maxWords = 4, maxCount = 10 }) {
  const dur = Math.max(1, Number(duration) || 1);
  const texts = (captions || []).map((c) => cleanCaption(c, maxWords)).filter(Boolean).slice(0, maxCount);
  if (!texts.length) return [];
  const n = texts.length;
  const per = Math.min(3.0, Math.max(1.3, dur / Math.max(1, n)));
  const used = per * n;
  const gap = Math.max(0.1, (dur - used) / (n + 1));
  const events = [];
  for (let i = 0; i < n; i++) {
    const start = gap * (i + 1) + per * i;
    const end = Math.min(dur - 0.05, start + per - 0.1);
    if (end - start >= 0.35) events.push({ text: texts[i], start, end });
  }
  return events;
}

// kelime-kelime (karaoke) altyazi: cumleyi 1-3 kelimelik parcalara boler,
// her parca 0.7-1.6 sn gorunur; parca boyu kisa ise punto buyur (vurus etkisi)
function captionChunks({ captions, duration, maxChunks = 26 }) {
  const dur = Math.max(1, Number(duration) || 1);
  const words = [];
  for (const c of captions || []) {
    const clean = cleanCaption(c, 6).split(' ').filter(Boolean);
    for (const w of clean) words.push(w);
  }
  if (!words.length) return [];

  // 2-3 kelimelik parcalar (tek kelimelik vuruslar da serpistirilir)
  const chunks = [];
  let i = 0;
  while (i < words.length) {
    const left = words.length - i;
    const take = left === 4 ? 2 : left >= 3 ? (chunks.length % 3 === 2 ? 1 : 2) : left;
    chunks.push(words.slice(i, i + take).join(' '));
    i += take;
  }
  // cok uzun klipte parca sayisini sinirla (filtre grafigi sismesin)
  const list = chunks.slice(0, maxChunks);
  const n = list.length;
  const raw = dur / n;
  const per = Math.min(1.7, Math.max(0.7, raw * 0.78));
  const gap = Math.max(0.05, (dur - per * n) / (n + 1));
  const events = [];
  for (let k = 0; k < n; k++) {
    const start = gap * (k + 1) + per * k;
    const end = Math.min(dur - 0.04, start + per);
    if (end - start < 0.3) continue;
    events.push({ text: list[k], start, end, tone: k % 4 === 3 ? 'yellow' : 'white' });
  }
  return events;
}

// flash enable ifadesi: her punch aninda kisa beyaz parlama
function flashEnableExpr(points, duration) {
  const parts = [];
  for (const p of points || []) {
    const s = Number(p);
    if (!Number.isFinite(s) || s >= duration) continue;
    parts.push(`between(t\\,${s.toFixed(2)}\\,${(s + 0.07).toFixed(2)})`);
  }
  return parts.length ? parts.join('+') : null;
}

// --- filtre grafigi insasi (v4) ---
function buildFiltergraph({ mode, plan, duration, font, channel, src, profile, speech }) {
  const M = MODES[mode] || MODES.beyinbiyak;
  const dur = Math.max(1, Number(duration) || 1);
  const portrait = !!(src && src.height && src.width && src.height > src.width * 1.05);
  // kamera profili varsa: YARI YARIYA duzen (ust kamera / alt oyun)
  const split = !!(profile && Number(profile.w) > 0 && Number(profile.h) > 0);
  const speechOnly = split && String(profile.subtitles || '') === 'speech';
  const parts = [];

  if (split) {
    // 1a) yari yariya: ust = yayinci kamerasi, alt = oyun goruntusu (siyah serit yok)
    const cx = Number(profile.x) || 0, cy = Number(profile.y) || 0;
    const cw = Number(profile.w), chh = Number(profile.h);
    const half = Math.round(H / 2);
    const gameAspect = (W / half).toFixed(4); // 1.125 -> 9:8 oyun paneli
    parts.push('fps=30,setsar=1,split=2[cam0][game0]');
    parts.push(
      `[cam0]crop=w=floor(iw*${cw.toFixed(4)}/2)*2:h=floor(ih*${chh.toFixed(4)}/2)*2:` +
      `x=floor(iw*${cx.toFixed(4)}/2)*2:y=floor(ih*${cy.toFixed(4)}/2)*2,` +
      `scale=${W}:${half}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${half},` +
      `eq=contrast=1.08:saturation=1.12,unsharp=5:5:0.9:5:5:0.0[camv]`
    );
    // oyun karesi kameranin ters tarafina hizalanir: sagdaki kamera kutusu + reklam bandi
    // panelde tekrarlanmaz, ama kare merkezi korunur (oyunun kendi altyazisi kesilmez)
    // side=left: kamera solda (or. ishowspeed) -> oyun karesi kameranin sagindan baslar
    const gameX = String(profile.side || '').toLowerCase() === 'left'
      ? `min(iw-ow,iw*${(cx + cw + 0.01).toFixed(4)})`
      : `max(0,iw*${cx.toFixed(4)}-ow)`;
    parts.push(
      `[game0]crop=w=floor(ih*${gameAspect}/2)*2:h=ih:x='${gameX}':y=0,` +
      `scale=${W}:${half}:flags=lanczos,eq=contrast=1.06:saturation=1.12,unsharp=5:5:0.55:5:5:0.05[gamev]`
    );
    parts.push('[camv][gamev]vstack=inputs=2[base]');
  } else {
    // 1b) dikey kompozisyon: dikey kaynak tam ekran, yatay kaynak bulanik cerceveli
    parts.push('fps=30,setsar=1,split=2[bg][fg]');
    if (portrait) {
      parts.push(`[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=28,eq=brightness=-0.08:contrast=1.05:saturation=0.8[bgb]`);
      parts.push(`[fg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},eq=contrast=1.05:saturation=1.1,unsharp=5:5:0.35:5:5:0.05[fgs]`);
    } else {
      // bulanik arka plan KARARTILMAZ: koyu sahnelerde ust/alt bant siyah bosluk gibi gorunuyordu
      parts.push(`[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},scale=iw*1.12:ih*1.12,crop=${W}:${H},gblur=sigma=42,eq=brightness=0.04:contrast=1.04:saturation=0.9[bgb]`);
      parts.push('[fg]scale=1800:-2:flags=lanczos,eq=contrast=1.06:saturation=1.1,unsharp=5:5:0.4:5:5:0.05[fgs]');
    }
    parts.push('[bgb][fgs]overlay=(W-w)/2:(H-h)/2[base]');
  }

  // 2) zoom punch'lari: tek zoompan zinciri, yumusak atak/birakma
  //    (yari yariya duzende zoom yok -> kamera/oyun siniri kaymaz)
  let zooms = [];
  if (split) {
    parts.push('[base]null[z]');
  } else {
    zooms = planZoomPoints({ points: plan.zoom_points, duration: dur, mode });
    const zExpr = buildZoomExpr({ points: zooms, duration: dur, punch: M.punch || 0.15, drift: M.shaky ? 0.03 : 0.06 });
    parts.push(`[base]zoompan=z='${zExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}[z]`);
  }

  // 3) mod efektleri
  const fx = [M.eq].filter(Boolean);
  fx.push('eq=brightness=0.01:saturation=1.02');
  fx.push('vignette=PI/8');
  if (M.grain) fx.push('noise=alls=4:allf=t');
  else if (!split) fx.push('noise=alls=2:allf=t'); // yari yariya: goruntu temiz kalsin (daha kaliteli)
  // kayip-kamera sallantisi kareyi kirpiyor; QA 1080x1920 bekledigi icin geri olceklenir
  if (M.shaky) fx.push(`crop=w=iw*0.965:h=ih*0.965:x='(iw-ow)/2+7*sin(t*11)':y='(ih-oh)/2+5*cos(t*15)',scale=${W}:${H}:flags=lanczos`);
  if (M.flash) {
    const fe = flashEnableExpr(zooms, dur);
    if (fe) fx.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.45:t=fill:enable='${fe}'`);
  }
  parts.push(`[z]${fx.join(',')}[vedit]`);
  const cur = '[vedit]';

  // 4) altyazilar: BUYUK HARF, pop-in, esit tempo
  //    speechOnly: sadece GERCEK konusma cumleleri; transkript yoksa altyazi hic yok
  const fontFile = fontfileSafe(font);
  const events = Array.isArray(speech) && speech.length
    ? speech.map((c) => ({ text: String(c.text || '').replace(/%/g, ''), start: Number(c.start), end: Number(c.end), tone: 'white' }))
    : (speechOnly ? [] : captionChunks({ captions: plan.captions, duration: dur }));
  const dw = [];
  for (const ev of events) {
    if (!Number.isFinite(ev.start) || !Number.isFinite(ev.end) || ev.end <= ev.start) continue;
    const text = trUpper(ev.text);
    const len = text.length;
    // kisa parca -> buyuk punto; uzun cumlede punto kuculur ki tasmasin
    const size = split
      ? Math.max(42, Math.min(88, Math.floor(980 / (Math.max(8, len) * 0.58))))
      : (len > 24 ? 66 : len > 16 ? 80 : len > 9 ? 96 : 110);
    const s = Math.max(0, ev.start).toFixed(2);
    const e = Math.min(dur - 0.04, ev.end).toFixed(2);
    const color = ev.tone === 'yellow' ? '0xFFD400' : 'white';
    const popY = `max(0\\,1-(t-${s})/0.14)*26`;
    const alpha = `min(1\\,(t-${s})/0.07)*min(1\\,(${e}+0.10-t)/0.10)`;
    // yari yariya: altyazi oyun panelinin ust bandinda (oyunun kendi altyazisiyla cakismaz)
    const yExpr = split ? 'h*0.548-text_h/2' : `h*0.72-text_h+${popY}`;
    // 1) arkada yumusak sari isik (okunurluk + enerji)
    dw.push(
      `drawtext=${fontFile}text='${escapeDrawtext(text)}':` +
      `enable='between(t,${s},${e})':` +
      `x=(w-text_w)/2:y=${yExpr}:fontsize=${size}:fontcolor=0xFFD400@0.35:` +
      `borderw=${split ? 16 : 22}:bordercolor=0xFFD400@0.22:alpha='${alpha}'`
    );
    // 2) asil altyazi: kalin kontur + golge
    dw.push(
      `drawtext=${fontFile}text='${escapeDrawtext(text)}':` +
      `enable='between(t,${s},${e})':` +
      `x=(w-text_w)/2:y=${yExpr}:fontsize=${size}:fontcolor=${color}:` +
      `borderw=${split ? 8 : 10}:bordercolor=black@0.94:` +
      `shadowx=0:shadowy=7:shadowcolor=black@0.6:` +
      `alpha='${alpha}'`
    );
  }

  // hook: ilk 2 sn, ustte sari rozet (siyah yazi) - uydurma metin, konusma modunda yok
  if (plan.hook && !speechOnly && !split) {
    const hook = cleanCaption(plan.hook, 4).toUpperCase();
    dw.push(
      `drawtext=${fontFile}text='${escapeDrawtext(hook)}':` +
      `enable='between(t,0,1.9)':x=(w-text_w)/2:y=h*0.12+max(0\\,1-t/0.18)*30:` +
      `fontsize=58:fontcolor=black:box=1:boxcolor=0xFFD400@0.94:boxborderw=24:` +
      `alpha='min(1\\,t/0.10)*min(1\\,(2.05-t)/0.15)'`
    );
  }

  // kanal etiketi (sol alt) + tamamlanan ilerleme cubugu
  // yari yariya duzende etiket ustte (alt taraftaki oyun altyazisiyla cakismaz)
  dw.push(
    `drawtext=${fontFile}text='${escapeDrawtext('@' + (channel || 'clip'))}':` +
    (split
      ? `x=36:y=34:fontsize=30:fontcolor=white@0.7:borderw=3:bordercolor=black@0.5`
      : `x=40:y=h-118:fontsize=32:fontcolor=white@0.75:borderw=3:bordercolor=black@0.5`)
  );
  dw.push(
    `drawbox=x=0:y=ih-10:w='iw*min(t/${dur.toFixed(2)}\\,1)':h=10:color=0xFFD400@0.92:t=fill`
  );

  // 5) giris/cikis fade
  const fadeOutSt = Math.max(0, dur - 0.3).toFixed(2);
  parts.push(`${cur}${dw.join(',')},fade=t=in:st=0:d=0.22,fade=t=out:st=${fadeOutSt}:d=0.3[vout]`);

  // 6) ses: temiz giris + konusma EQ + kompresor + esit seviye + limiter
  const audio =
    '[0:a]highpass=f=85,' +
    'equalizer=f=260:t=q:w=1.1:g=-3,equalizer=f=3200:t=q:w=1.3:g=3.5,' +
    'acompressor=threshold=0.12:ratio=3.5:attack=6:release=160,' +
    'loudnorm=I=-14:TP=-1.5:LRA=9,alimiter=limit=0.95[aout]';

  return { filter: parts.join(';') + ';' + audio, map: ['-map', '[vout]', '-map', '[aout]'], zooms };
}

// --- ana render ---
async function renderClip({ input, output, plan, mode, channel, crf = 19, onLog, profile, speech }) {
  const info = await probe(input);
  const duration = Math.min(info.duration || 30, 59);
  const font = pickFont();
  const { filter, map } = buildFiltergraph({
    mode, plan, duration, font, channel, profile, speech,
    src: { width: info.width, height: info.height },
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });

  const args = [
    '-y', '-loglevel', 'error',
    '-i', input,
    '-t', duration.toFixed(2),
    '-filter_complex', filter,
    ...map,
    '-c:v', 'libx264', '-preset', 'faster', '-crf', String(crf),
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    '-r', String(FPS),
    output,
  ];
  await new Promise((resolve, reject) => {
    execFile(ffmpegPath(), args, { windowsHide: true, timeout: 600000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`ffmpeg render: ${err.message} | ${String(stderr).slice(-500)}`));
      else resolve();
    });
  });
  const outInfo = await probe(output);
  return { output, duration: outInfo.duration, size: outInfo.size, width: W, height: H };
}

function planFileFor(output) {
  return path.join(path.dirname(output), 'plan.json');
}

function readPlanFor(output) {
  try { return JSON.parse(fs.readFileSync(planFileFor(output), 'utf8')); } catch (_) { return null; }
}

// L2 ana akis: aday -> plan -> render
async function editCandidate({ cand, sourceFile, env, settings }) {
  const modeList = settings.trendModes || ['beyinbiyak'];
  let plan = null;
  const info = await probe(sourceFile);
  const duration = Math.min(info.duration || 30, 59);
  if (aiAvailable(env).length) {
    try {
      plan = await llmEditPlan({
        channel: cand.channel, reason: cand.reason,
        chat: JSON.parse(cand.chat_excerpt || '[]'),
        trendModes: modeList, apiKey: env.GROQ_API_KEY,
      });
    } catch (e) { log('editor', `LLM plan hatasi (fallback): ${e.message}`); }
  }
  if (!plan || !plan.trend_mode) plan = fallbackPlan({ trendModes: modeList, channel: cand.channel, duration });
  if (!modeList.includes(plan.trend_mode)) plan.trend_mode = modeList[0];

  // kamera profili (or. elraenn): yari yariya duzen + gercek konusma altyazisi
  // sadece YouTube VOD klipleri icin (twitch kliplerinde kamera kutusu yok)
  const profile = cand.platform === 'youtube' ? camProfileFor(settings, cand.channel) : null;
  const speechOnly = !!(profile && String(profile.subtitles || '') === 'speech');
  let speech = null;
  if (speechOnly) {
    speech = await speechCuesFor({ sourceFile, duration, env, lang: profile.lang || 'tr' });
  }

  const outDir = path.join(path.dirname(sourceFile), 'out');
  const output = path.join(outDir, 'final.mp4');
  const res = await renderClip({
    input: sourceFile, output, plan, mode: plan.trend_mode, channel: cand.channel, profile, speech,
  });
  try {
    fs.writeFileSync(planFileFor(output), JSON.stringify({
      ...plan, at: nowIso(), layout: profile ? 'cam-split' : 'auto', speech: speech || [],
    }, null, 2), 'utf8');
  } catch (e) { log('editor', `plan.json yazilamadi: ${e.message}`); }
  log('editor', `${cand.id} render OK [${plan.trend_mode}${profile ? ' cam-split' : ''}${speech ? ` ${speech.length} altyazi` : ''}] ${res.duration.toFixed(1)}s ${Math.round(res.size / 1024)}KB`);
  return { ...res, plan, mode: plan.trend_mode, speech };
}

// panelden yeniden montaj: ayni kaynak, secilen trend modu
async function renderWithMode({ cand, sourceFile, mode, settings, output }) {
  const modeList = (settings || {}).trendModes || Object.keys(MODES);
  const useMode = modeList.includes(mode) ? mode : modeList[0];
  const prev = cand && cand.output_path ? readPlanFor(cand.output_path) : null;
  const info = await probe(sourceFile);
  const duration = Math.min(info.duration || 30, 59);
  const plan = prev || fallbackPlan({ trendModes: modeList, channel: (cand && cand.channel) || 'clip', duration });
  plan.trend_mode = useMode;
  const profile = cand && cand.platform === 'youtube' ? camProfileFor(settings, cand.channel) : null;
  let speech = plan && Array.isArray(plan.speech) && plan.speech.length ? plan.speech : null;
  if (!speech && profile && String(profile.subtitles || '') === 'speech') {
    speech = await speechCuesFor({ sourceFile, duration, env: process.env, lang: profile.lang || 'tr' });
  }
  const out = output || path.join(path.dirname(sourceFile), 'out', `remix-${Date.now()}.mp4`);
  const res = await renderClip({ input: sourceFile, output: out, plan, mode: useMode, channel: cand && cand.channel, profile, speech });
  try {
    fs.writeFileSync(planFileFor(out), JSON.stringify({ ...plan, at: nowIso(), remix: true }, null, 2), 'utf8');
  } catch (_) {}
  log('editor', `${cand && cand.id} yeniden montaj [${useMode}] ${res.duration.toFixed(1)}s`);
  return { ...res, plan, mode: useMode };
}

module.exports = {
  MODES, buildFiltergraph, renderClip, editCandidate, renderWithMode, llmEditPlan, fallbackPlan,
  escapeDrawtext, cleanCaption, pickFont, planFileFor, readPlanFor, buildZoomExpr, planZoomPoints,
  captionEvents, captionChunks, W, H, FPS, camProfileFor, speechCuesFor, trUpper,
};
