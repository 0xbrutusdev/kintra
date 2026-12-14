/** `npm run seed`: wipe the local chain + database and seed again (LOCALNET only). */
import { boot } from '../boot';

const { ctx, persist } = await boot({ forceSeed: true });
persist.stop();
await ctx.dbHandle.close();
console.log('seeded');
process.exit(0);
