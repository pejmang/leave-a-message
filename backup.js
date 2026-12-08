// Consistent copy of the database while the app runs: node backup.js
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const day = new Date().toISOString().slice(0, 10);
const target = fileURLToPath(new URL(`./data/backup-${day}.db`, import.meta.url));
const db = new DatabaseSync(fileURLToPath(new URL('./data/farewell.db', import.meta.url)));
db.prepare('VACUUM INTO ?').run(target);
db.close();
console.log('Saved ' + target);

// CC Pejman GOHARI @ ORBii · https://orbii.fr
