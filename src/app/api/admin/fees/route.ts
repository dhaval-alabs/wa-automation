import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { parseCsvText } from "@/lib/csv-import";
import { parseFeeRows } from "@/lib/fees/rows";
import { applyImport, listInstallments } from "@/lib/fees/ledger";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// A defaulters sheet is a few hundred rows; this is a runaway guard, not a limit.
const MAX_CSV_BYTES = 2 * 1024 * 1024;

// Fee data lists names, phones and amounts owed: admins only, in the caller's
// own workspace. The workspace is passed explicitly to every fee function.
async function adminWorkspace(): Promise<string | null> {
  if (!(await requireRoleAdmin())) return null;
  return (await currentUser())?.tenantId ?? null;
}

// GET — every installment in this workspace.
export const GET = scoped(async () => {
  const tenantId = await adminWorkspace();
  if (!tenantId) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    return NextResponse.json({ installments: await listInstallments(tenantId) });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST { csv } — import the defaulters sheet exported as CSV.
// Rows that cannot be read come back in `problems` and are left untouched.
export const POST = scoped(async (req: Request) => {
  const tenantId = await adminWorkspace();
  if (!tenantId) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { csv?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (typeof body.csv !== "string" || !body.csv.trim()) return NextResponse.json({ error: "Paste or upload the sheet as CSV" }, { status: 400 });
  if (body.csv.length > MAX_CSV_BYTES) return NextResponse.json({ error: "That file is too large for a defaulters list" }, { status: 400 });

  const { installments, problems } = parseFeeRows(parseCsvText(body.csv));
  // A missing column means nothing in the file can be trusted. Importing it
  // would read as "every student was removed from the sheet".
  const headerProblem = problems.find(p => p.sheetRow === 1);
  if (headerProblem) return NextResponse.json({ error: `The file is ${headerProblem.reason}`, problems }, { status: 400 });

  try {
    const protect = problems.map(p => p.externalId).filter((id): id is string => !!id);
    const result = await applyImport(tenantId, installments, { protect });
    return NextResponse.json({ ...result, problems });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err), problems }, { status: 500 });
  }
});
