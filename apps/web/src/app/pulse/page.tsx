import type { Metadata } from 'next';
import { PulseView } from '@/components/pulse/pulse-view';

export const metadata: Metadata = {
  title: 'Pulse',
  description: 'Attention, momentum, community and market activity — four separate, sourced dimensions. Descriptive only; not a price signal.',
};

export default function PulsePage() {
  return <PulseView />;
}
