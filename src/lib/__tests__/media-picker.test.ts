// Loading the post grid for a comment-automation rule.
//
// This is a Meta App Review surface. The picker used to translate EVERY empty
// result into "token needs comment/media permissions" — including the two cases
// that are not errors at all (still loading, and an account with no posts). An
// invented permission warning sitting on screen is the kind of thing that gets
// an app rejected for the very permission it is claiming to lack.
//
// So the rule these tests hold: say what actually happened, and never guess.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchMock = vi.fn();
beforeEach(() => { vi.resetModules(); fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number, body: unknown) => ({ ok: false, status, json: async () => body });

const IG = { igUserId: "17841436962872471", token: "IGAAWB_test" };
const FB = { pageId: "1234567890", token: "EAA_test" };

describe("Instagram media", () => {
  it("returns the posts when Graph answers", async () => {
    fetchMock.mockResolvedValue(ok({ data: [
      { id: "1", caption: "Ganesh Chaturthi begins today.", media_type: "IMAGE", media_url: "https://cdn/1.jpg", permalink: "https://instagr.am/p/1", timestamp: "2026-09-05T00:00:00Z" },
      { id: "2", media_type: "VIDEO", thumbnail_url: "https://cdn/2.jpg", permalink: "https://instagr.am/p/2" },
    ] }));
    const { fetchIgMedia } = await import("../instagram");
    const r = await fetchIgMedia(IG);
    expect(r.error).toBeUndefined();
    expect(r.media.map(m => m.id)).toEqual(["1", "2"]);
    // A VIDEO has no media_url — falling back to thumbnail_url is what stops the
    // grid rendering blank tiles for every reel.
    expect(r.media[1].thumbnail).toBe("https://cdn/2.jpg");
  });

  it("calls graph.instagram.com, not graph.facebook.com", async () => {
    // An IGAA… business-login token is unparseable on graph.facebook.com, which
    // fails as "Cannot parse access token" — indistinguishable from a missing
    // permission unless the host is right.
    fetchMock.mockResolvedValue(ok({ data: [] }));
    const { fetchIgMedia } = await import("../instagram");
    await fetchIgMedia(IG);
    expect(String(fetchMock.mock.calls[0][0])).toContain("graph.instagram.com");
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("graph.facebook.com");
  });

  it("reports Meta's OWN message rather than inventing a cause", async () => {
    fetchMock.mockResolvedValue(fail(401, { error: { message: "Invalid OAuth access token - Cannot parse access token", code: 190 } }));
    const { fetchIgMedia } = await import("../instagram");
    const r = await fetchIgMedia(IG);
    expect(r.media).toEqual([]);
    expect(r.error).toBe("Invalid OAuth access token - Cannot parse access token");
    expect(r.error).not.toMatch(/permission/i);   // the old copy said this, wrongly
  });

  it("distinguishes an ACCOUNT WITH NO POSTS from a failure", async () => {
    fetchMock.mockResolvedValue(ok({ data: [] }));
    const { fetchIgMedia } = await import("../instagram");
    expect(await fetchIgMedia(IG)).toEqual({ media: [] });   // no error key at all
  });

  it("says which credential is missing instead of calling Meta with nothing", async () => {
    const { fetchIgMedia } = await import("../instagram");
    expect((await fetchIgMedia({ igUserId: "", token: "t" })).error).toMatch(/user id/i);
    expect((await fetchIgMedia({ igUserId: "1", token: "" })).error).toMatch(/access token/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("survives a non-JSON body and a thrown request", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error("not json"); } });
    const { fetchIgMedia } = await import("../instagram");
    expect((await fetchIgMedia(IG)).error).toContain("502");

    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    const { fetchIgMedia: again } = await import("../instagram");
    expect((await again(IG)).error).toBe("ECONNRESET");
  });
});

describe("Facebook Page posts", () => {
  it("returns the posts when Graph answers", async () => {
    fetchMock.mockResolvedValue(ok({ data: [
      { id: "123_456", message: "Hello", full_picture: "https://cdn/p.jpg", permalink_url: "https://fb/p", created_time: "2026-09-05T00:00:00Z", status_type: "added_photos" },
    ] }));
    const { fetchFbPosts } = await import("../messenger");
    const r = await fetchFbPosts(FB);
    expect(r.error).toBeUndefined();
    // The {pageId}_{postId} form is what the webhook's post_id matches against.
    expect(r.media[0].id).toBe("123_456");
  });

  it("reports Meta's own message rather than naming a permission", async () => {
    fetchMock.mockResolvedValue(fail(403, { error: { message: "(#10) Application does not have permission for this action", code: 10 } }));
    const { fetchFbPosts } = await import("../messenger");
    const r = await fetchFbPosts(FB);
    expect(r.error).toBe("(#10) Application does not have permission for this action");
    // The old copy asserted pages_read_engagement specifically, whatever went wrong.
    expect(r.error).not.toContain("pages_read_engagement");
  });

  it("distinguishes a Page with no posts from a failure", async () => {
    fetchMock.mockResolvedValue(ok({ data: [] }));
    const { fetchFbPosts } = await import("../messenger");
    expect(await fetchFbPosts(FB)).toEqual({ media: [] });
  });

  it("says which credential is missing instead of calling Meta with nothing", async () => {
    const { fetchFbPosts } = await import("../messenger");
    expect((await fetchFbPosts({ pageId: "", token: "t" })).error).toMatch(/page id/i);
    expect((await fetchFbPosts({ pageId: "1", token: "" })).error).toMatch(/access token/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
