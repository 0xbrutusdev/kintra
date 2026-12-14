import { EcosystemView } from '@/components/ecosystem/ecosystem-view';

// Next 16: `params` is a Promise in server components. The segment accepts a human slug or id.
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <EcosystemView slug={decodeURIComponent(slug)} />;
}
