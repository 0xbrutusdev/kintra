import type { Metadata } from 'next';
import { EcosystemsIndex } from '@/components/ecosystem/ecosystems-index';

export const metadata: Metadata = { title: 'Ecosystems' };

export default function Page() {
  return <EcosystemsIndex />;
}
