// Upload a file from the browser, straight to storage.
//
// Why not POST the file to /api/upload: a Vercel function accepts at most
// 4.5 MB in a request body, so anything bigger failed before our own checks
// ever ran. Here the bytes go from the browser to a private staging bucket and
// only small JSON goes through our functions:
//   1. fingerprint the file (SHA-256) in the browser
//   2. /api/upload/sign  - checks type, size and plan limits; if this business
//      already stores the same bytes it answers with the link and we stop
//   3. PUT the bytes to the signed staging URL
//   4. /api/upload/complete - checks the real bytes and stores them
//
// Client-safe: no server imports.

export type UploadPurpose = "chat" | "asset";
export interface UploadResult { url?: string; error?: string }

async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return res.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

export async function uploadFile(file: File, purpose: UploadPurpose = "asset"): Promise<UploadResult> {
  try {
    const sha256 = await sha256Hex(file);
    const meta = { name: file.name, type: file.type, size: file.size, sha256 };
    const signRes = await fetch("/api/upload/sign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(meta) });
    const sign = await json(signRes);
    if (!signRes.ok) return { error: (sign.error as string) || "Upload failed. Try again." };
    if (typeof sign.url === "string") return { url: sign.url };              // already stored: nothing to send

    // The server names the headers: Supabase staging and Cloudflare R2 staging
    // want different ones, and R2's CORS rule refuses any header it was not told about.
    const headers = sign.uploadHeaders && typeof sign.uploadHeaders === "object"
      ? sign.uploadHeaders as Record<string, string>
      : { "Content-Type": file.type || "application/octet-stream" };
    const put = await fetch(sign.uploadUrl as string, { method: "PUT", headers, body: file });
    if (!put.ok) return { error: "Upload failed. Check your connection and try again." };

    const doneRes = await fetch("/api/upload/complete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stagingPath: sign.stagingPath, name: file.name, type: file.type, sha256, purpose }),
    });
    const done = await json(doneRes);
    if (!doneRes.ok || typeof done.url !== "string") return { error: (done.error as string) || "Upload failed. Try again." };
    return { url: done.url };
  } catch {
    return { error: "Upload failed. Try again." };
  }
}
