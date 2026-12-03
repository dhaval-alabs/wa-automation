import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { loadAiSpend } from "@/lib/aispend";
import { currentPeriod, burstLimit } from "@/lib/aibudget";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET /api/owner/ai-spend?period=YYYY-MM — what AI cost us, per business and
// overall, against what we collect for it. Owner only, checked here as well as
// in the layout, because this route is addressable directly.
//
// Cost is from the token counts Google returned on each call, priced at
// aipricing.ts. Revenue is at list price (nothing is invoiced yet), so the
// payload carries the caveat rather than leaving the page to remember it.
export async function GET(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });

  const asked = new URL(req.url).searchParams.get("period") ?? "";
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : currentPeriod();

  try {
    const report = await loadAiSpend(period);
    const budget = Number((process.env.AI_PLATFORM_MONTHLY_BUDGET_INR ?? "").trim());
    return NextResponse.json({
      ...report,
      settings: {
        creditPaise: report.creditPaise,
        usdInr: report.rate,
        burstPer10Min: burstLimit(),
        platformBudgetInr: Number.isFinite(budget) && budget > 0 ? budget : null,
        // Whether businesses run on their own Google project, never the key.
        separateManagedKey: !!(process.env.MANAGED_GEMINI_API_KEY ?? "").trim(),
      },
      estimated: true,
      basis: "Cost is priced from the tokens Google reported on each call. Revenue is at list price for paying accounts; nothing has been invoiced.",
    });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "AI spend could not be read") }, { status: 500 });
  }
}
