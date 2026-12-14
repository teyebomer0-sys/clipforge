#!/usr/bin/env node
'use strict';
/*
  bin/oauth-once.js - YouTube upload icin TEK SEFERLIK Google OAuth yardimcisi
  (hazir yol: Google'in "OAuth for Desktop Apps" loopback flow'u - kutupane gerekmez)

  Kullanim (en fazla 2 dakika, tarayicida 1 tik):
    1) .env doldur:  GOOGLE_CLIENT_ID=...  GOOGLE_CLIENT_SECRET=...
       (Google Cloud Console > APIs & Credentials > Create > OAuth client ID > "Desktop app")
       Not: OAuth consent screen "Testing" ise once "Publish app" yap (yoksa token 7 gunde olur!)
    2) node bin/oauth-once.js
    3) acilan tarayicida Google hesabinla giris yap + "Allow" (bir kez)
    4) refresh token otomatik .env'ye yazilir - bitti

  Akis: localhost sunucusu ac -> tarayiciyi onay URL'ine yonlendir -> callback'de kod al
        -> kodu refresh token'a cevir -> .env'ye yaz. Sifir npm bagon (node built-ins).
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ENV = path.join(ROOT, '.env');
const PORT = 51789;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl';

function loadEnv() {
  if (!fs.existsSync(ENV)) return {};
  const out = {};
  for (const line of fs.readFileSync(ENV, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] && !m[2].startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function setEnvKey(key, value) {
  let txt = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8') : '';
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
  if (re.test(txt)) txt = txt.replace(re, `${key}=${value}`);
  else txt = txt.trimEnd() + `\n${key}=${value}\n`;
  fs.writeFileSync(ENV, txt, 'utf8');
}

function openBrowser(url) {
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

async function exchangeCode(code, clientId, clientSecret) {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: REDIRECT,
    grant_type: 'authorization_code',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const txt = await res.text();
  let j = {};
  try { j = JSON.parse(txt); } catch (_) {}
  if (!res.ok || !j.refresh_token) {
    throw new Error(`token degisimi ${res.status}: ${txt.slice(0, 300)}`);
  }
  return j;
}

(async () => {
  const env = { ...process.env, ...loadEnv() };
  const cid = env.GOOGLE_CLIENT_ID;
  const csec = env.GOOGLE_CLIENT_SECRET;
  if (!cid || !csec) {
    console.error('EKSIK: .env icinde GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET olmali.');
    console.error('  1) https://console.cloud.google.com/apis/credentials olustur');
    console.error('  2) OAuth consent screen > "Publish app" (Testing modu tokeni 7 gunde oldurur)');
    console.error('  3) Create credentials > OAuth client ID > Application type: Desktop app');
    process.exit(1);
  }

  const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: cid,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent', // refresh token garanti (ilk izinde zaten verilir)
    include_granted_scopes: 'true',
  });

  console.log('=== ClipFab YouTube OAuth (tek seferlik) ===');
  console.log(`redirect: ${REDIRECT}`);
  console.log('tarayici aciliyor... acilmazsa bu adresi kopyala:');
  console.log(authUrl + '\n');

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (u.pathname !== '/callback') { res.writeHead(404); return res.end(); }
    const err = u.searchParams.get('error');
    const code = u.searchParams.get('code');
    if (err || !code) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`HATA: ${err || 'kod yok'}`);
      console.error(`[hata] ${err || 'callbackde kod yok'}`);
      return server.close();
    }
    try {
      const tok = await exchangeCode(code, cid, csec);
      if (!tok.refresh_token) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('refresh_token yok! Google consent ekraninda ONCE tum izinleri geri cek (https://myaccount.google.com/permissions) sonra tekrar dene.');
        console.error('[hata] refresh_token yok - google.com/permissions ile izni geri cekip tekrar calistir');
        return server.close();
      }
      setEnvKey('GOOGLE_REFRESH_TOKEN', tok.refresh_token);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('TAMAM! Refresh token .env\'ye yazildi. Bu sekmeyi kapatabilirsin.');
      console.log(`OK refresh_token alindi (${tok.refresh_token.length} karakter) -> .env yazildi`);
      console.log('SONRAKI: node test/selftest.js  |  motor2 batch yayina hazir');
      server.close();
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('HATA: ' + e.message);
      console.error(`[hata] ${e.message}`);
      server.close();
    }
  });

  server.listen(PORT, '127.0.0.1', () => {
    openBrowser(authUrl);
    console.log(`sunucu dinliyor: ${REDIRECT} (kapatmak icin Ctrl+C / 2 dk timeout)`);
  });

  setTimeout(() => { console.error('timeout (15 dk) - tekrar calistir'); server.close(); process.exit(1); }, 900000);
})().catch((e) => { console.error(e); process.exit(1); });
