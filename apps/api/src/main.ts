import { ConfigError } from './config';
import { boot } from './boot';
import { buildServer } from './http/app';
import { startWorkers } from './workers';
import { startActivitySimulator } from './workers/activity';

async function main() {
  const { ctx, persist, config } = await boot();
  const server = await buildServer(ctx);
  await server.listen({ port: config.port, host: config.host });
  const stopWorkers = startWorkers(ctx);
  const stopSim = startActivitySimulator(ctx);
  void ctx.rewards.reconcileAll().catch(() => undefined);
  ctx.log.info({ port: config.port, cluster: config.cluster, simulatedActivity: ctx.simulatedActivity }, 'KINTRA API listening');

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    ctx.log.info({ signal }, 'shutting down');
    stopSim(); stopWorkers();
    try {
      await ctx.indexer.catchUp().catch(() => undefined);
      await ctx.indexer.stop();
      ctx.gateway.stop();
      await server.close();
      persist.stop();
      await ctx.dbHandle.close();
    } finally { process.exit(0); }
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(s, () => void shutdown(s));
}

main().catch((e) => {
  // never print env or key material; ConfigError messages are safe by construction
  console.error(e instanceof ConfigError ? `Configuration error: ${e.message}` : e);
  process.exit(1);
});
