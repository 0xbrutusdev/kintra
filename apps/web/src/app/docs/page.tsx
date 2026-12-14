import type { Metadata } from 'next';
import { DocsView } from '@/components/docs/docs-view';

export const metadata: Metadata = { title: 'Docs', description: 'How KINTRA works: the two-hop market, identity vs relationship, launching, fees, attention, transaction safety and risks.' };

export default function DocsPage() {
  return <DocsView />;
}
