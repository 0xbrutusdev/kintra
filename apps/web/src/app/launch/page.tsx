import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LaunchWizard } from '@/components/launch/launch-wizard';

export const metadata: Metadata = {
  title: 'Launch Studio',
  description: 'Launch a community coin linked to a human, with a public relationship label, previewed costs and irreversible settings before signature.',
};

export default function LaunchPage() {
  return (
    // LaunchWizard reads ?draft= and ?human= via useSearchParams, which needs a Suspense boundary (Next 16).
    <Suspense fallback={<div className="py-24 text-center text-sm text-muted">Loading Launch Studio…</div>}>
      <LaunchWizard />
    </Suspense>
  );
}
