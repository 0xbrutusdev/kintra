/**
 * LOCALNET ONLY: creates / restores the simulated cluster and persists its snapshot next to
 * the database so chain and read models stay consistent across restarts. This is the single
 * place that imports `@kintra/chain-sim`; everything else sees only `ChainAdapter`.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { createSimChain, restoreSimChain, type SimChain } from '@kintra/chain-sim';
import { assertSimAllowed, type AppConfig } from '../config';

/** the seeded history starts a week in the past, so slot 0 must be earlier than that */
const GENESIS_LEAD_MS = 8 * 86_400_000;

export function createLocalChain(config: Pick<AppConfig, 'cluster' | 'operator'>, now: () => number = Date.now): SimChain {
  assertSimAllowed(config);
  return createSimChain({ cluster: config.cluster, operator: config.operator, now, genesisTime: now() - GENESIS_LEAD_MS });
}

export const snapshotPath = (dataDir: string) => path.join(dataDir, 'chain.json');

export function loadLocalChain(config: AppConfig, log: Logger): { chain: SimChain; restored: boolean } {
  assertSimAllowed(config);
  const file = snapshotPath(config.dataDir);
  // the previous good snapshot is kept as .bak, so one damaged write does not force a full reseed
  for (const candidate of [file, `${file}.bak`]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const chain = restoreSimChain(fs.readFileSync(candidate, 'utf8'), { cluster: config.cluster, operator: config.operator });
      log.info({ headSeq: chain.headSeq, from: path.basename(candidate) }, 'simulated chain restored from snapshot');
      return { chain, restored: true };
    } catch (e) {
      log.error({ err: e instanceof Error ? e.message : String(e), file: path.basename(candidate) }, 'chain snapshot could not be restored');
    }
  }
  log.warn('no usable chain snapshot; starting a new simulated chain');
  return { chain: createLocalChain(config), restored: false };
}

/** Debounced snapshot writer (atomic: fsynced temp file + rename, previous snapshot kept as .bak). Returns flush/stop. */
export function persistLocalChain(chain: SimChain, dataDir: string, log: Logger, debounceMs = 1_000): { flush(): void; stop(): void } {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = snapshotPath(dataDir);
  let timer: NodeJS.Timeout | null = null;
  let dirty = false;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return;
    dirty = false;
    try {
      const tmp = `${file}.tmp`;
      // fsync before rename: otherwise a hard kill can leave a renamed file whose data never hit disk
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, chain.snapshot()); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
      fs.renameSync(tmp, file);
    } catch (e) {
      dirty = true;
      log.error({ err: e instanceof Error ? e.message : String(e) }, 'failed to persist chain snapshot');
    }
  };
  const off = chain.onTransaction(() => {
    dirty = true;
    timer ??= setTimeout(flush, debounceMs);
  });
  return { flush: () => { dirty = true; flush(); }, stop: () => { off(); flush(); } };
}
