'use strict';
// zoompan z= icinde hangi zaman degiskeni calisiyor? (t YOK, on/n/it dene)
const { execFile } = require('child_process');
const path = require('path');
const FF = path.join(os.homedir(), "Desktop", "New folder", "deneme", "gta6-kit", "tools", "ffmpeg-9.0.2-essentials_build", "bin", "ffmpeg.exe");
const SRC = path.join(__dirname, '..', 'data', 'out', 'selftest-src.mp4');
const OUT = path.join(os.tmpdir(), "opencode", "zt2.mp4");

function run(label, z) {
  const vf = `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=640x360:fps=30`;
  return new Promise((resolve) => {
    execFile(FF, ['-y', '-loglevel', 'error', '-i', SRC, '-t', '3', '-vf', vf,
      '-frames:v', '5', '-an', OUT], { windowsHide: true, timeout: 60000 }, (err, _o, se) => {
      const msg = err ? String(se).split('\n').filter(Boolean)[0] : 'OK';
      console.log(`${err ? 'FAIL' : ' OK '} | ${label.padEnd(26)} | ${msg.slice(0, 130)}`);
      resolve(!err);
    });
  });
}

(async () => {
  await run('on ile between', '1+0.14*between(on,30,48)');
  await run('n ile between', '1+0.14*between(n,30,48)');
  await run('it ile between', '1+0.14*between(it,1.0,1.6)');
  await run('on ile if', 'if(lt(on,48),1.14,1)');
  await run('ot ile between', '1+0.14*between(ot,1.0,1.6)');
  await run('zoom degiskeni', '1+0.14*lt(zoom,1.1)');
  process.exit(0);
})();
