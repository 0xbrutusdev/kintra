/**
 * Localnet wallet. Keys are generated and kept IN THE BROWSER; the server never sees a secret
 * key and never signs for the user (spec 03 §2 — no custody). On the simulated cluster a wallet
 * is either a demo persona (public, label-derived key — see shared/demo.ts) or a burner key in
 * localStorage. Neither can hold real assets. A devnet/mainnet build would replace this file with
 * a Wallet Standard adapter exposing the same context.
 *
 *   const w = useWallet();
 *   w.publicKey, w.session, w.balances, w.openConnect(), await w.ensureSession()
 */
'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEMO_PERSONAS, base58, generateKeypair, keypairFromSecret, keypairFromSeed, signBytes, signTx,
  type DemoPersonaId, type Keypair, type Session, type SignedTransaction, type SimTransaction, type WalletAccounts,
} from '@kintra/shared';
import { api, ApiError } from './api';

const STORAGE_KEY = 'kintra.localnet.wallet';
type Stored = { kind: 'persona'; id: DemoPersonaId } | { kind: 'burner'; secret: string };

export interface WalletContext {
  /** false until localStorage has been read (avoid hydration flicker) */
  ready: boolean;
  publicKey: string | null;
  label: string | null;
  personaId: DemoPersonaId | null;
  session: Session | null;
  isAdmin: boolean;
  balances: WalletAccounts | undefined;
  refreshBalances: () => void;
  connectPersona: (id: DemoPersonaId) => void;
  createBurner: () => void;
  disconnect: () => void;
  /** nonce → sign message → verify. Resolves with the session. */
  signIn: () => Promise<Session>;
  /** returns the current session or runs signIn() */
  ensureSession: () => Promise<Session>;
  signOut: () => Promise<void>;
  /** re-read the server session (e.g. after a role change) */
  refreshSession: () => Promise<Session | null>;
  /** low-level: prefer useTxFlow().run so the user reviews what they sign */
  signTransaction: (tx: SimTransaction) => SignedTransaction;
  connectOpen: boolean;
  openConnect: () => void;
  closeConnect: () => void;
}

const Ctx = createContext<WalletContext | null>(null);

function load(): { kp: Keypair; stored: Stored } | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Stored;
    if (stored.kind === 'persona') {
      const p = DEMO_PERSONAS.find((x) => x.id === stored.id);
      return p ? { kp: keypairFromSeed(p.seed), stored } : null;
    }
    return { kp: keypairFromSecret(base58.decode(stored.secret)), stored };
  } catch {
    return null;
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [wallet, setWallet] = useState<{ kp: Keypair; stored: Stored } | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  const publicKey = wallet?.kp.publicKey ?? null;

  // hydrate wallet + reconcile any existing server session with it
  useEffect(() => {
    const w = load();
    setWallet(w);
    setReady(true);
    api('authSession')
      .then(async ({ session: s }) => {
        if (s && w && s.wallet === w.kp.publicKey) setSession(s);
        else if (s) await api('authLogout').catch(() => {});
      })
      .catch(() => {});
  }, []);

  const dropSession = useCallback(async () => {
    setSession(null);
    await api('authLogout').catch(() => {});
    qc.removeQueries({ queryKey: ['getStudio'] });
  }, [qc]);

  const setAndStore = useCallback((next: { kp: Keypair; stored: Stored } | null) => {
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next.stored));
    else localStorage.removeItem(STORAGE_KEY);
    setWallet(next);
    void dropSession();
  }, [dropSession]);

  const connectPersona = useCallback((id: DemoPersonaId) => {
    const p = DEMO_PERSONAS.find((x) => x.id === id)!;
    setAndStore({ kp: keypairFromSeed(p.seed), stored: { kind: 'persona', id } });
    setConnectOpen(false);
  }, [setAndStore]);

  const createBurner = useCallback(() => {
    const kp = generateKeypair();
    setAndStore({ kp, stored: { kind: 'burner', secret: base58.encode(kp.secretKey) } });
    setConnectOpen(false);
  }, [setAndStore]);

  const disconnect = useCallback(() => setAndStore(null), [setAndStore]);

  const signIn = useCallback(async (): Promise<Session> => {
    if (!wallet) throw new ApiError('UNAUTHENTICATED', 'Connect a wallet first.', 401);
    const { nonce, message } = await api('authNonce', { body: { wallet: wallet.kp.publicKey } });
    // Only ever sign the server message if it names THIS wallet — never a transaction-shaped payload.
    if (!message.includes(wallet.kp.publicKey) || message.startsWith('KINTRA-SIM-TX')) {
      throw new ApiError('SIGNATURE_INVALID', 'Refused to sign an unexpected sign-in message.', 400);
    }
    const signature = signBytes(new TextEncoder().encode(message), wallet.kp.secretKey);
    const s = await api('authVerify', { body: { wallet: wallet.kp.publicKey, nonce, signature } });
    setSession(s);
    return s;
  }, [wallet]);

  const ensureSession = useCallback(async () => {
    if (session && Date.parse(session.expiresAt) > Date.now() + 5_000) return session;
    return signIn();
  }, [session, signIn]);

  const refreshSession = useCallback(async () => {
    const { session: s } = await api('authSession');
    const next = s && wallet && s.wallet === wallet.kp.publicKey ? s : null;
    setSession(next);
    return next;
  }, [wallet]);

  const signTransaction = useCallback((tx: SimTransaction) => {
    if (!wallet) throw new Error('No wallet connected');
    return signTx(tx, wallet.kp);
  }, [wallet]);

  const balancesQuery = useQuery({
    queryKey: ['rpcAccounts', publicKey],
    queryFn: () => api('rpcAccounts', { params: { wallet: publicKey! } }),
    enabled: !!publicKey,
    refetchInterval: 8_000,
  });

  const value = useMemo<WalletContext>(() => {
    const persona = wallet?.stored.kind === 'persona' ? DEMO_PERSONAS.find((p) => p.id === (wallet.stored as { id: string }).id) ?? null : null;
    return {
      ready,
      publicKey,
      label: wallet ? persona?.label ?? 'Localnet burner' : null,
      personaId: persona?.id ?? null,
      session,
      isAdmin: !!session?.roles.includes('ADMIN'),
      balances: publicKey ? balancesQuery.data : undefined,
      refreshBalances: () => { void qc.invalidateQueries({ queryKey: ['rpcAccounts', publicKey] }); },
      connectPersona,
      createBurner,
      disconnect,
      signIn,
      ensureSession,
      signOut: dropSession,
      refreshSession,
      signTransaction,
      connectOpen,
      openConnect: () => setConnectOpen(true),
      closeConnect: () => setConnectOpen(false),
    };
  }, [ready, publicKey, wallet, session, balancesQuery.data, qc, connectPersona, createBurner, disconnect, signIn, ensureSession, dropSession, refreshSession, signTransaction, connectOpen]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletContext {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWallet must be used inside <WalletProvider>');
  return v;
}
