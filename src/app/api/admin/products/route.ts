import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { listProducts, saveProduct, deleteProduct, type Product } from "@/lib/commerce";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try { return NextResponse.json({ products: await listProducts() }); }
  catch (err) { return NextResponse.json({ products: [], error: errorMessage(err) }); }
});

export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("catalog"); if (gate) return gate; }
  let body: Partial<Product> & { name?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "Product name is required" }, { status: 400 });
  // The editor sends `Math.round((Number(price) || 0) * 100)`, so a typo turns
  // into a FREE product rather than an error — "abc" and "0" arrive looking
  // identical. The UI now refuses non-numeric input, but the API is where it
  // has to be settled: anything else posting here would hit the same trap.
  //
  // Zero is still allowed, because a genuinely free product is a real thing.
  // What is refused is a price that is not a number at all, is negative, or is
  // not finite — none of which anybody means to charge.
  //
  // Typed strictly rather than coerced. `Number("abc")` is NaN, and
  // JSON.stringify turns NaN into null — so a coercing check would read the
  // typo back as 0 and wave it through, which is the exact bug being closed.
  if (body.priceCents !== undefined) {
    const cents = body.priceCents as unknown;
    if (typeof cents !== "number" || !Number.isFinite(cents) || !Number.isInteger(cents) || cents < 0) {
      return NextResponse.json({ error: "Price must be a whole, non-negative amount." }, { status: 400 });
    }
  }
  try {
    const p = await saveProduct({ ...body, name: body.name! });
    logActivity(await currentUser(), "product.save", p.name);
    return NextResponse.json({ success: true, product: p });
  } catch (err) { return NextResponse.json({ error: `${errorMessage(err)} — make sure migration 0020 is applied` }, { status: 500 }); }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deleteProduct(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});
