import type { Metadata } from 'next';
import { PortfolioView } from '@/components/portfolio/portfolio-view';

export const metadata: Metadata = { title: 'Portfolio', description: 'Chain balances valued at current effective SOL prices, and your trade history.' };

export default function PortfolioPage() {
  return <PortfolioView />;
}
