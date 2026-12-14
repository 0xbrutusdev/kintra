import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { Instrument_Serif } from 'next/font/google';
import './globals.css';
import { Providers } from './providers';
import { Shell } from '@/components/shell/shell';

const display = Instrument_Serif({ subsets: ['latin'], weight: '400', variable: '--font-display-serif', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'KINTRA — Where humans become ecosystems', template: '%s · KINTRA' },
  description: 'Discover people, explore their communities, launch transparently, and trade with clear market and relationship information. Localnet simulation build.',
};
export const viewport: Viewport = { themeColor: '#09090b', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${display.variable}`} suppressHydrationWarning>
      <body>
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
