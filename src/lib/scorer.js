const { chat: aiChat, available: aiAvailable } = require('./ai-providers');
'use strict';
/*
  scorer.js - L1 viral skorlama
  Once saf heuristik (key olmadan da calisir), GROQ_API_KEY varsa LLM gerekce ekler.
  cikti: { score: 0-100, reason, method: 'heuristic'|'llm' }
*/

// --- heuristik: L0 metriklerinden 0-100 skor ---
function heuristicScore(st) {
  let s = 0;
  // z-skoru agirlikli (z=3 -> ~50, z=6+ -> ~75)
  s += Math.min(75, Math.max(0, (st.z - 1) * 15));
  // konusmaci cesitliligi (bot/tek-kisi spam'e karsi)
  s += Math.min(10, st.uniqueSpeakers * 2);
  // emote yogunluğu = eglence/hype sinyali
  s += Math.min(10, st.emoteRatio * 5);
  // mutlak hiz (10sn'de >=20 mesaj = kalabalik ani)
  s += Math.min(5, st.windowCount / 4);
  return Math.max(0, Math.min(100, Math.round(s)));
}

function heuristicReason(st, score) {
  const parts = [];
  parts.push(`z=${st.z} (${st.winRate}/sn taban ${st.baselineRate}/sn)`);
  parts.push(`${st.windowCount} mesaj/${10}s, ${st.uniqueSpeakers} konuşmacı`);
  parts.push(`emote oranı ${st.emoteRatio}`);
  return `Otomatik skor ${score}: ${parts.join(', ')}`;
}

// --- LLM gerekcesi (Groq free) ---
async function llmReason({ channel, metrics, chat, apiKey }) {
  const body = {
    model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    messages: [
      {
        role: 'system',
        content:
          'Sen bir Twitch viral klip editörüsün. Sohbet hızlanması anını değerlendir. ' +
          'SADECE tek satir JSON don: {"score":0-100,"reason":"<=120 karakter TR"}. ' +
          'Yuksek skor: surpriz/sok, komiklik, important moment, hype. ' +
          'Dusuk skor: spam, bot, normal sohbet, sikici.',
      },
      {
        role: 'user',
        content: `Kanal: #${channel}\nMetrikler: ${JSON.stringify(metrics)}\nSohbet (son anlar):\n${chat.slice(0, 25).join('\n')}`,
      },
    ],
    temperature: 0.3,
    max_tokens: 120,
    response_format: { type: 'json_object' },
  };
  const { json: j } = await aiChat(body, { timeoutMs: 12000 });
  const txt = j.choices?.[0]?.message?.content || '{}';
  const parsed = JSON.parse(txt);
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0)));
  return { score, reason: String(parsed.reason || '').slice(0, 200) };
}

// ana giris
async function scoreCandidate({ channel, metrics, chat, settings, env }) {
  const h = heuristicScore(metrics);
  const base = { score: h, reason: heuristicReason(metrics, h), method: 'heuristic' };
  if (!aiAvailable(env).length) return base;
  try {
    const llm = await llmReason({ channel, metrics, chat, apiKey: key });
    // agirlik: heuristik %40, llm %60 (LLM amaclarimizi tasiyor)
    const blend = Math.round(0.4 * h + 0.6 * llm.score);
    return { score: blend, reason: llm.reason, method: 'llm', heuristic: h };
  } catch (e) {
    return { ...base, reason: `${base.reason} (LLM yok: ${e.message})` };
  }
}

module.exports = { heuristicScore, heuristicReason, scoreCandidate, llmReason };
