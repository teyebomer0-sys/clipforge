'use strict';
// yt-dlp ile Twitch: 1) klip indirme (anonim) 2) canli HLS m3u8 ucretsiz alinabilir mi?
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const YTDLP = path.join(os.homedir(), "AppData", "Local", "Microsoft", "WinGet", "Packages", "yt-dlp.yt-dlp_Microsoft.Winget.Source_8wekyb3d8bbwe", "yt-dlp.exe");
const OUTDIR = path.join(__dirname, '..', 'data', 'out');
fs.mkdirSync(OUTDIR, { recursive: true });

function run(args, timeout = 90000) {
  return new Promise((res) => {
    execFile(YTDLP, args, { windowsHide: true, timeout }, (e, o, s) => {
      res({ code: e ? e.code : 0, out: String(o), err: String(s) });
    });
  });
}

(async () => {
  // 1) rastgele bir klip indir (anonim, public client-id yt-dlp icinde)
  const clipUrl = 'https://www.twitch.tv/xqc/clip/DeliciousDelightfulPicklesWOOP';
  console.log('=== KLIP INDIRME ===');
  const r1 = await run(['-f', 'bv*+ba/b', '-o', path.join(OUTDIR, 'probe-clip.%(ext)s'), '--no-playlist', clipUrl]);
  console.log(`code=${r1.code}`);
  console.log((r1.out + r1.err).split('\n').filter((l) => /Destination|Downloading|has already|ERROR|error/i.test(l)).slice(0, 8).join('\n'));
  const clipFile = fs.readdirSync(OUTDIR).find((f) => f.startsWith('probe-clip.'));
  if (clipFile) {
    const st = fs.statSync(path.join(OUTDIR, clipFile));
    console.log(`DOSYA: ${clipFile} (${(st.size / 1024).toFixed(0)} KB)`);
  } else console.log('klip dosyasi uretilmedi');

  // 2) canli yayin m3u8 (sadece URL listesi, indirme yok)
  console.log('\n=== CANLI HLS (m3u8 listesi) ===');
  const r2 = await run(['-g', '-f', 'bv*[height<=720]/b[height<=720]', 'https://www.twitch.tv/xqc']);
  console.log(`code=${r2.code}`);
  const urls = (r2.out + r2.err).split('\n').filter((l) => l.startsWith('http'));
  if (urls.length) console.log(`M3U8 ALINDI (${urls.length}):\n  ${urls[0].slice(0, 180)}...`);
  else console.log((r2.out + r2.err).split('\n').filter((l) => /ERROR|error/i.test(l)).slice(0, 5).join('\n') || 'URL yok');

  process.exit(0);
})();
