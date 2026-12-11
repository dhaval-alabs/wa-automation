import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { tagFacets, detailKeys, detailValues } from "@/lib/contactfacets";
import { humanize } from "@/lib/rulechoices";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — what the broadcast screen offers as dropdowns (contactfacets.ts):
//   (no key)  → tags in use and the contact details, each with labels
//   ?key=city → that detail's values, with how many people have each
// Only this business's contacts; anyone signed in who can broadcast.
export const GET = scoped(async (req: Request) => {
  if (!(await currentUser())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const key = params.get("key");
  try {
    if (key) return NextResponse.json(await detailValues(key));
    const [tags, keys] = await Promise.all([tagFacets(), detailKeys()]);
    return NextResponse.json({ tags, details: keys.map(k => ({ key: k, label: humanize(k.replace(/^mc_/, "")) })) });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});
