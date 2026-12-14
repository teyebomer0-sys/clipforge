'use strict';
// Ham IRC debug v2: 16 kanal + 60sn, PRIVMSG sayaci
const net = require('net');
const CH = ['fextralife', 'gaules', 'roshtein', 'esl', 'faceit', 'riotgames',
  'wtcn', 'jahrein', 'pqueen', 'elraenn', 'kendinemuzisyen', 'berkcanguven',
  'xqc', 'ibai', 'admiralbulldog', 'grubby'];
const sock = net.createConnection({ host: 'irc.chat.twitch.tv', port: 6667 }, () => {
  sock.write('NICK justinfan54321\r\n');
  for (const c of CH) sock.write(`JOIN #${c}\r\n`);
  console.log(`[dbg] ${CH.length} kanala JOIN gonderildi`);
});
sock.setEncoding('utf8');
let priv = 0, lines = 0;
const perCh = {};
sock.on('data', (d) => {
  for (const line of d.split('\r\n')) {
    if (!line) continue;
    lines++;
    const m = /^:([^!]+)!.* PRIVMSG (#([^ ]+)) :(.*)$/.exec(line);
    if (m) {
      priv++;
      perCh[m[3]] = (perCh[m[3]] || 0) + 1;
      if (priv <= 6) console.log(`  #${m[3]} ${m[1]}: ${m[4].slice(0, 70)}`);
    }
  }
});
sock.on('error', (e) => console.log('ERR', e.message));
setTimeout(() => {
  console.log(`[dbg] 60sn son: toplam satir=${lines} PRIVMSG=${priv}`);
  console.log('[dbg] kanal basina:', JSON.stringify(perCh));
  sock.destroy(); process.exit(priv > 0 ? 0 : 1);
}, 60000);
