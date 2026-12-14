'use strict';
/*
  ai-providers.js — ücretsiz LLM provider havuzu + fallback zinciri.
  Hepsi OpenAI-format /chat/completions konuşur. Key olmayan provider atlanır.
  Sıra: Groq → Gemini → OpenRouter → Mistral → Cloudflare → NVIDIA → Cohere → SambaNova
*/

const PROVIDERS = [
  {
    name: 'groq',
    key: 'GROQ_API_KEY',
    base: 'https://api.groq.com/openai/v1',
    model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
  },
  {
    name: 'gemini',
    key: 'GEMINI_API_KEY',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  },
  {
    name: 'openrouter',
    key: 'OPENROUTER_API_KEY',
    base: 'https://openrouter.ai/api/v1',
    model: process.env.OPENROUTER_MODEL || 'google/gemma-3-27b-it:free',
  },
  {
    name: 'mistral',
    key: 'MISTRAL_API_KEY',
    base: 'https://api.mistral.ai/v1',
    model: process.env.MISTRAL_MODEL || 'mistral-small-latest',
  },
  {
    name: 'cloudflare',
    key: 'CLOUDFLARE_API_TOKEN',
    base: 'https://api.cloudflare.com/client/v4/accounts/' + (process.env.CLOUDFLARE_ACCOUNT_ID || '') + '/ai/v1',
    model: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct',
  },
  {
    name: 'nvidia',
    key: 'NVIDIA_API_KEY',
    base: 'https://integrate.api.nvidia.com/v1',
    model: process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
  },
  {
    name: 'cohere',
    key: 'COHERE_API_KEY',
    base: 'https://api.cohere.ai/compatibility/v1',
    model: process.env.COHERE_MODEL || 'command-a-03-2025',
  },
  {
    name: 'sambanova',
    key: 'SAMBANOVA_API_KEY',
    base: 'https://api.sambanova.ai/v1',
    model: process.env.SAMBANOVA_MODEL || 'Meta-Llama-3.3-70B-Instruct',
  },
];

function available(env = process.env) {
  return PROVIDERS.filter((p) => env[p.key] && env[p.key].length > 0);
}

/**
 * OpenAI-format chat completion, provider'ları sırayla dener.
 * @param {object} body  chat/completions gövdesi (model alanı override edilir)
 * @param {object} opts  { env, timeoutMs, onProvider }
 * @returns {Promise<{json:object, provider:string}>}
 */
async function chat(body, opts = {}) {
  const env = opts.env || process.env;
  const timeoutMs = opts.timeoutMs || 15000;
  const pool = available(env);
  if (!pool.length) throw new Error('hicbir AI provider keyi tanimli degil');

  let last = '';
  for (const p of pool) {
    if (p.name === 'cloudflare' && !env.CLOUDFLARE_ACCOUNT_ID) continue;
    const payload = { ...body, model: env[p.key + '_MODEL'] || p.model };
    try {
      const res = await fetch(p.base.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env[p.key]}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) { last = `${p.name} ${res.status}`; continue; }
      const json = await res.json();
      if (opts.onProvider) opts.onProvider(p.name);
      return { json, provider: p.name };
    } catch (e) {
      last = `${p.name} ${e.message}`;
    }
  }
  throw new Error(`tum provider'lar basarisiz: ${last}`);
}

module.exports = { PROVIDERS, available, chat };
