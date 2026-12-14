import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Trade' };

export default function CoinLayout({ children }: { children: React.ReactNode }) {
  return children;
}
