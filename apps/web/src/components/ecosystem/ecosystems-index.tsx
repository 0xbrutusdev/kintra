/**
 * /ecosystems — constellation preview of the top ecosystems + full ranking table.
 */
'use client';

import { useApiMeta } from '@/lib/api';
import { Freshness } from '@/components/domain';
import { Card, CardHeader, Empty, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { Constellation } from './constellation';
import { EcosystemTable } from './rankings';

export function EcosystemsIndex() {
  const q = useApiMeta('listEcosystems', { query: { limit: 100 } }, { refetchInterval: 45_000 });
  const rows = q.data?.data;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="A human, their community coins and collaborators" title="Ecosystems" action={q.data && <Freshness asOf={q.data.meta.asOf} slot={q.data.meta.slot} />}>
        Every human is the centre of an ecosystem. Explore who is connected and how — official, unofficial, pending and revoked relationships are always drawn differently.
      </PageHeader>

      {q.isError ? <Card><ErrorState error={q.error} retry={() => q.refetch()} /></Card> : (
        <>
          <Card className="overflow-hidden">
            <CardHeader eyebrow="Top ecosystems by rank" title="Constellation" action={<span className="text-[11px] text-subtle">Select a system to open its graph</span>} />
            <div className="border-t border-line bg-[radial-gradient(ellipse_at_center,#8f7ff70f,transparent_70%)]">
              {rows ? (rows.length ? <Constellation rows={rows} height={500} limit={11} /> : <Empty title="No ecosystems yet" />) : <Skeleton className="m-4 h-[420px]" />}
            </div>
          </Card>
          <Card>
            <CardHeader eyebrow="Rolling 24h" title="Rankings" />
            <div className="border-t border-line">
              {rows ? (rows.length ? <EcosystemTable rows={rows} /> : <Empty title="No ecosystems yet" />) : <div className="space-y-2 p-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-11" />)}</div>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
