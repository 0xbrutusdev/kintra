import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex flex-col items-center gap-3 py-24 text-center">
      <p className="eyebrow">404</p>
      <h1 className="display text-5xl">Nothing in this orbit</h1>
      <p className="max-w-sm text-sm text-muted">That page, profile or token does not exist on this cluster.</p>
      <Link href="/" className="mt-2 text-sm text-iris-strong hover:underline">Back to overview</Link>
    </div>
  );
}
