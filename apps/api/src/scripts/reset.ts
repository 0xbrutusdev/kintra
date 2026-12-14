/** `npm run db:reset`: delete apps/api/.data (PGlite files + chain snapshot). The next boot reseeds. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', process.env.DATA_DIR ?? '.data');
fs.rmSync(dir, { recursive: true, force: true });
console.log(`removed ${dir}`);
