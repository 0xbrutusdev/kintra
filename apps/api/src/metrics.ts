import { percentile } from './util';

/** In-process operational counters surfaced by GET /status (spec 12 §5). */
export class Metrics {
  private quoteLatencies: number[] = [];
  quoteCount = 0;
  quoteExpired = 0;
  quoteFailures: Record<string, number> = {};
  simulationFailures: Record<string, number> = {};
  sendFailures: Record<string, number> = {};
  eventsPublished = 0;

  recordQuote(ms: number): void {
    this.quoteCount++;
    this.quoteLatencies.push(ms);
    if (this.quoteLatencies.length > 2000) this.quoteLatencies.splice(0, this.quoteLatencies.length - 2000);
  }
  recordQuoteFailure(code: string): void {
    this.quoteFailures[code] = (this.quoteFailures[code] ?? 0) + 1;
    if (code === 'QUOTE_EXPIRED') this.quoteExpired++;
  }
  recordSimulationFailure(code: string): void {
    this.simulationFailures[code] = (this.simulationFailures[code] ?? 0) + 1;
  }
  recordSendFailure(code: string): void {
    this.sendFailures[code] = (this.sendFailures[code] ?? 0) + 1;
  }
  quoteStats(): { count: number; p50Ms: number; p95Ms: number; expired: number } {
    const s = [...this.quoteLatencies].sort((a, b) => a - b);
    return { count: this.quoteCount, p50Ms: percentile(s, 50), p95Ms: percentile(s, 95), expired: this.quoteExpired };
  }
}
