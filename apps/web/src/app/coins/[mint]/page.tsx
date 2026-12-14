'use client';

import { useParams } from 'next/navigation';
import { CoinTerminal } from '@/components/market/coin-terminal';

export default function CoinPage() {
  const { mint } = useParams<{ mint: string }>();
  return <CoinTerminal key={mint} mint={decodeURIComponent(mint)} />;
}
