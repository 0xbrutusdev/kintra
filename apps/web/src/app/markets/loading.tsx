import { Skeleton } from '@/components/ui';

export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading markets">
      <Skeleton className="h-12 w-80" />
      <Skeleton className="h-9 w-full max-w-md" />
      <div className="panel space-y-2 p-4">
        {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-9" />)}
      </div>
    </div>
  );
}
