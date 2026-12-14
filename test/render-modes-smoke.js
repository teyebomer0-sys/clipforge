#!/usr/bin/env node
'use strict';
/*
  test/render-modes-smoke.js - her trend modunun gercek ffmpeg render'dan gectigini kanitlar
  kisa (6sn) sentetik kaynak + tum modlar; filtre sozdizimi hatalari burada yakalanir
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const { ffmpegPath } = require(path.join(ROOT, 'src', 'lib', 'clipper'));
const { MODES, renderClip } = require(path.join(ROOT, 'src', 'lib', 'editor'));

(async () => {
  const outDir = path.join(ROOT, 'data', 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const src = path.join(outDir, 'modes-src.mp4');
  if (!fs.existsSync(src)) {
    execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  }
  const plan = { captions: ['BU NEYDI', 'KOMIK AN', 'ABONE OL'], zoom_points: [1.0, 3.2], hook: 'IZLE' };
  let fail = 0;
  for (const mode of Object.keys(MODES)) {
    const out = path.join(outDir, `mode-${mode}.mp4`);
    const t0 = Date.now();
    try {
      const r = await renderClip({ input: src, output: out, plan, mode, channel: 'smoke' });
      console.log(`  ✅ ${mode.padEnd(15)} ${r.duration.toFixed(1)}s ${Math.round(r.size / 1024)}KB ${Date.now() - t0}ms`);
    } catch (e) {
      fail++;
      console.log(`  ❌ ${mode}: ${e.message}`);
    }
  }
  console.log(fail ? `\nMOD SMOKE: ${fail} HATA` : `\nMOD SMOKE: ${Object.keys(MODES).length} mod gecti`);
  process.exit(fail ? 1 : 0);
})();
