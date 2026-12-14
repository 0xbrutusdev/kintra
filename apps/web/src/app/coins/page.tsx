import { redirect } from 'next/navigation';

/** /coins has no index of its own: the market table lives at /markets. */
export default function CoinsIndex() {
  redirect('/markets');
}
