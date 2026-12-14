'use strict';
// zoompan/drawtext ifade deneme matrisi - execFile ile, shell yok
const { execFile } = require('child_process');
const path = require('path');
const FF = path.join(os.homedir(), "Desktop", "New folder", "deneme", "gta6-kit", "tools", "ffmpeg-9.0.2-essentials_build", "bin", "ffmpeg.exe");
const SRC = path.join(__dirname, '..', 'data', 'out', 'selftest-src.mp4');
const OUT = path.join(os.tmpdir(), "opencode", "zt.mp4");

function run(label, vf) {
  return new Promise((resolve) => {
    execFile(FF, ['-y', '-loglevel', 'error', '-i', SRC, '-t', '3', '-vf', vf,
      '-frames:v', '5', '-an', OUT], { windowsHide: true, timeout: 60000 }, (err, _o, se) => {
      const msg = err ? String(se).split('\n').filter(Boolean)[0] : 'OK';
      console.log(`${err ? 'FAIL' : ' OK '} | ${label.padEnd(34)} | ${msg.slice(0, 140)}`);
      resolve(!err);
    });
  });
}

(async () => {
  const ZP = (z) => `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=640x360:fps=30`;
  console.log('--- zoompan z ifadeleri ---');
  await run('sabit (kommasiz)', ZP('1+0.14'));
  await run('lt(t,1.6)', ZP('1+0.14*lt(t,1.6)'));
  await run('lt(t\\,1.6) kacisli', ZP('1+0.14*lt(t\\,1.6)'));
  await run('between(t,1.0,1.6)', ZP('1+0.14*between(t,1.0,1.6)'));
  await run('between(t\\,1.0\\,1.6) kacisli', ZP('1+0.14*between(t\\,1.0\\,1.6)'));
  await run('lt(on,48) - n degiskeni', ZP('1+0.14*lt(on,48)'));
  await run('if(lt(t,1.6),1.14,1)', ZP('if(lt(t,1.6),1.14,1)'));
  await run('z=sadece t', ZP('1+0.14*t/10'));
  console.log('--- komut satiri virgul (filter ayirici) testi ---');
  await run('iki zoompan zinciri', ZP('1') + ',' + ZP('1.1'));
  console.log('--- drawtext enable ---');
  const DT = (en) => `drawtext=text=HELLO:enable='${en}':x=10:y=10:fontsize=40:fontcolor=white:fontfile='C\\:/Windows/Fonts/arialbd.ttf'`;
  await run('enable between(t,1.0,2.0)', DT('between(t,1.0,2.0)'));
  await run('enable between kacisli', DT('between(t\\,1.0\\,2.0)'));
  await run('enable lt(t,2.0)', DT('lt(t,2.0)'));
  process.exit(0);
})();
