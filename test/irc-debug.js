'use strict';
// Ham IRC debug: neler geldigini goruntule
const net = require('net');
const sock = net.createConnection({ host: 'irc.chat.twitch.tv', port: 6667 }, () => {
  sock.write('NICK justinfan54321\r\n');
  sock.write('JOIN #xqc\r\n');
  sock.write('JOIN #jahrein\r\n');
  console.log('[dbg] NICK + JOIN gonderildi');
});
sock.setEncoding('utf8');
let n = 0;
sock.on('data', (d) => {
  for (const line of d.split('\r\n')) {
    if (!line) continue;
    n++;
    if (n <= 40 || /PRIVMSG/.test(line)) console.log('  << ' + line.slice(0, 140));
  }
});
sock.on('error', (e) => console.log('ERR', e.message));
setTimeout(() => { console.log(`[dbg] toplam satir=${n}`); sock.destroy(); process.exit(0); }, 20000);
