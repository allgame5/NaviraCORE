import { createApp } from './app.js';
import { loadTls } from './tls.js';

const port = Number(process.env.PORT || 8080);
const dataDir = process.env.DATA_DIR || './data';
const offline = process.env.ALLOW_OFFLINE === '1';
// TLS=0 nur zum Ausprobieren auf dem eigenen PC.
const { tls, pin } = process.env.TLS === '0' ? { tls: null, pin: '' } : loadTls(dataDir);

const app = createApp({ dataDir, offline, tls, pin });
app.server.listen(port, () => {
  console.log(`NaviraCORE-Server läuft auf Port ${port}`);
  if (pin) console.log(`Adresse für den Launcher: ${process.env.PUBLIC_ADDRESS || 'DEINE-IP:PORT'}#${pin}`);
  else console.warn('TLS ist aus: nur lokal verwenden.');
  if (offline) console.warn('ACHTUNG: ALLOW_OFFLINE=1 – jeder kann sich als jeder ausgeben. Nur zum lokalen Testen!');
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.close().then(() => process.exit(0)));
