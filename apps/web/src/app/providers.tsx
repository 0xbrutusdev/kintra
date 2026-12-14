'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { RealtimeProvider } from '@/lib/realtime';
import { WalletProvider } from '@/lib/wallet';
import { TxFlowProvider } from '@/components/tx/tx-flow';
import { TooltipProvider } from '@/components/ui';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 4_000,
        refetchOnWindowFocus: false,
        retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      },
    },
  }));
  return (
    <QueryClientProvider client={client}>
      <RealtimeProvider>
        <WalletProvider>
          <TooltipProvider>
            <TxFlowProvider>{children}</TxFlowProvider>
          </TooltipProvider>
        </WalletProvider>
      </RealtimeProvider>
    </QueryClientProvider>
  );
}
