export const dynamic = "force-dynamic";

import { CmsShell } from "@/components/cms/cms-shell";
import { PriceListReview } from "@/components/cms/price-list-review";
import "../arlistak.css";

export default async function ArlistaReviewPage({ params }: { params: Promise<{ snapshotId: string }> }) {
  const { snapshotId } = await params;
  return (
    <CmsShell>
      <PriceListReview id={snapshotId} />
    </CmsShell>
  );
}
