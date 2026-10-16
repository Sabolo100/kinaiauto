export const dynamic = "force-dynamic";

import "../fotogyujto.css";
import { CmsShell } from "@/components/cms/cms-shell";
import { PhotoReviewPage } from "@/components/cms/photo-review-page";

export default async function FotogyujtoJobPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  return (
    <CmsShell>
      <PhotoReviewPage jobId={jobId} />
    </CmsShell>
  );
}
