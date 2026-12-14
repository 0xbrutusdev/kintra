import type { Metadata } from 'next';
import { StatusView } from '@/components/status/status-view';

export const metadata: Metadata = { title: 'System status', description: 'Operational dashboard: cluster, indexer, quotes, transactions, realtime, reconciliation and mainnet readiness.' };

export default function StatusPage() {
  return <StatusView />;
}
