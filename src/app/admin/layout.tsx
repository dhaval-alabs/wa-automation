import type { ReactNode } from "react";
import ImpersonationBanner from "./_impersonation-banner";
import { NoticeHost } from "@/components/notice";

// Wraps every admin screen, including the owner console nested below it, so the
// impersonation banner cannot be missing from a page somebody adds later.
//
// Mounting it here rather than inside the one big admin page is the whole
// point: the failure mode is a screen that shows another business's data
// without saying so, and "remember to add the banner" is not a mechanism.
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ImpersonationBanner />
      {children}
      {/* Where a failed action says so; see components/notice.tsx. */}
      <NoticeHost />
    </>
  );
}
