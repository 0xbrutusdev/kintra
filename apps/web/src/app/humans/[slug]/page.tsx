import { HumanProfile } from '@/components/human/human-profile';

// Next 16: `params` is a Promise in server components.
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <HumanProfile slug={decodeURIComponent(slug)} />;
}
