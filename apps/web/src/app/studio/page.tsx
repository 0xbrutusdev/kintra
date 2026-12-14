import type { Metadata } from 'next';
import { StudioConsole } from '@/components/studio/studio-console';

export const metadata: Metadata = {
  title: 'Creator Studio',
  description: 'Profile claim state, scoped authorizations, association approvals, collaborations and launched coins.',
};

export default function StudioPage() {
  return <StudioConsole />;
}
