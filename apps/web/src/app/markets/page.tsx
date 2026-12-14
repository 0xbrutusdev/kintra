'use client';

import { PageHeader } from '@/components/ui';
import { MarketTable } from '@/components/market/market-table';

export default function MarketsPage() {
  return (
    <>
      <PageHeader eyebrow="Markets" title="Every market, in one table">
        Community coins trade through their human&apos;s market in one atomic route. Human markets trade directly against SOL.
        Prices are effective SOL prices read from indexed pool reserves; relationship labels say whether the person authorized a coin.
      </PageHeader>
      <MarketTable />
    </>
  );
}
