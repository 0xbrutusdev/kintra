import type { Metadata } from 'next';
import { RewardsView } from '@/components/rewards/rewards-view';

export const metadata: Metadata = { title: 'Rewards', description: 'Claimable fee shares from on-chain entitlement, the append-only ledger, reconciliation and how fees flow.' };

export default function RewardsPage() {
  return <RewardsView />;
}
