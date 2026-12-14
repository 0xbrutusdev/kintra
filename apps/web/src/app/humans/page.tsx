import type { Metadata } from 'next';
import { HumansDirectory } from '@/components/human/humans-directory';

export const metadata: Metadata = { title: 'Humans' };

export default function Page() {
  return <HumansDirectory />;
}
