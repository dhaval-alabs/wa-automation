// "Fill in the blanks" from each person's own details (11 Dec 2026).
//
// The broadcast screen offered only "Their first name" or "Same text for
// everyone", so a masterclass reminder could not carry each registrant's own
// join link: everyone got one pasted link. A blank can now be one of the
// person's saved details ({{contact.attr.<key>}} or {{contact.email}}, the
// spelling automatic rules already use), filled per person.
import { describe, it, expect, vi, beforeEach } from "vitest";

const contacts = [
  { phone: "919800000001", email: "asha@example.com", attributes: { mc_join_url: "https://zoom.example/w/1?tk=a", mc_session_date: "Sun, 13 December 2026", seats: 2 } },
  { phone: "919800000002", email: null, attributes: { mc_session_date: "Sun, 13 December 2026", mc_join_url: "   " } },
];
const from = vi.fn();
let failRead = false;
const fakeDb = {
  from(table: string) {
    from(table);
    return {
      select() {
        return {
          in: async (_col: string, vals: string[]) => failRead ? { data: null, error: { message: "read failed" } } : { data: contacts.filter(c => vals.includes(c.phone)), error: null },
          or: async (expr: string) => ({ data: contacts.filter(c => expr.split(",").some(p => c.phone.endsWith(p.replace("phone.like.*", "")))), error: null }),
        };
      },
    };
  },
};
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../tenantfilter", () => ({ ownRows: <Q,>(q: Q) => q }));

const { detailToken, EMAIL_TOKEN, detailTokenKey, hasDetailTokens, fillDetails, detailLabel, fillRecipients, detailsByPhone } = await import("../contactdetails");

beforeEach(() => { from.mockClear(); failRead = false; });

describe("detail tokens", () => {
  it("spells a detail the way automatic rules do", () => {
    expect(detailToken("mc_join_url")).toBe("{{contact.attr.mc_join_url}}");
    expect(EMAIL_TOKEN).toBe("{{contact.email}}");
  });
  it("reads which detail a whole blank is, and nothing else", () => {
    expect(detailTokenKey("{{contact.attr.mc_join_url}}")).toBe("mc_join_url");
    expect(detailTokenKey("{{contact.attr.Product Name}}")).toBe("Product Name");
    expect(detailTokenKey("{{contact.email}}")).toBe("email");
    expect(detailTokenKey("{name}")).toBeNull();
    expect(detailTokenKey("Sun 13 Dec, 8 PM")).toBeNull();
    expect(detailTokenKey("Join: {{contact.attr.mc_join_url}}")).toBeNull();
  });
  it("knows when a send needs anyone's details", () => {
    expect(hasDetailTokens(["{name}", "Sun 13 Dec"])).toBe(false);
    expect(hasDetailTokens(["{name}", "Link: {{contact.attr.mc_join_url}}"])).toBe(true);
  });
  it("labels a detail in plain words", () => {
    expect(detailLabel("mc_join_url")).toBe("Join url");
    expect(detailLabel("email")).toBe("Email");
    expect(detailLabel("city")).toBe("City");
    expect(detailLabel("Reg. Mode")).toBe("Reg Mode");
    expect(detailLabel("Fee amount")).toBe("Fee amount");
  });
});

describe("readable values", () => {
  it("a saved timestamp reads as an IST date and time, not machine text", () => {
    const p = { attributes: { mc_session_at: "2026-12-13T14:30:00.000Z", at: "2026-12-14T03:35:00+05:30" } };
    expect(fillDetails(["{{contact.attr.mc_session_at}}", "{{contact.attr.at}}"], p).values)
      .toEqual(["Sun, 13 Dec 2026, 8:00 PM", "Mon, 14 Dec 2026, 3:35 AM"]);
  });
  it("anything else is sent exactly as saved", () => {
    const p = { attributes: { due: "2026-12-15", d2: "12 Oct 2026", amt: "19,080", code: "2026-12-13T99:99" } };
    expect(fillDetails(["{{contact.attr.due}}", "{{contact.attr.d2}}", "{{contact.attr.amt}}", "{{contact.attr.code}}"], p).values)
      .toEqual(["2026-12-15", "12 Oct 2026", "19,080", "2026-12-13T99:99"]);
  });
});

describe("fillDetails", () => {
  const asha = contacts[0];
  it("fills each person's own values and leaves {name} for the send", () => {
    const r = fillDetails(["{name}", "{{contact.attr.mc_session_date}}", "Join: {{contact.attr.mc_join_url}}", "{{contact.email}}"], asha);
    expect(r).toEqual({ values: ["{name}", "Sun, 13 December 2026", "Join: https://zoom.example/w/1?tk=a", "asha@example.com"], missing: [] });
  });
  it("turns a number into text", () => {
    expect(fillDetails(["{{contact.attr.seats}}"], asha).values).toEqual(["2"]);
  });
  it("reports a missing or blank detail once, never fills it with nothing", () => {
    const r = fillDetails(["{{contact.attr.mc_join_url}}", "{{contact.attr.mc_join_url}}", "{{contact.email}}"], contacts[1]);
    expect(r.missing).toEqual(["mc_join_url", "email"]);
  });
  it("treats an unknown person as missing everything asked for", () => {
    expect(fillDetails(["{{contact.attr.city}}"], null).missing).toEqual(["city"]);
  });
  it("flattens line breaks and runs of spaces, which WhatsApp refuses in a blank", () => {
    const r = fillDetails(["{{contact.attr.note}}"], { attributes: { note: "line one\n\nline   two\t!" } });
    expect(r.values).toEqual(["line one line two !"]);
  });
});

describe("detailsByPhone / fillRecipients", () => {
  it("never reads contacts when no blank uses a detail", async () => {
    const people = [{ phone: "919800000001", fullName: "Asha" }];
    expect(await fillRecipients(["{name}", "Sun 13 Dec"], people)).toBe(people);
    expect(from).not.toHaveBeenCalled();
  });
  it("gives everyone who has the details their own values, and leaves the rest for the send to skip", async () => {
    const vars = ["{name}", "{{contact.attr.mc_session_date}}", "{{contact.attr.mc_join_url}}"];
    const out = await fillRecipients(vars, [
      { phone: "919800000001", fullName: "Asha Verma" },
      { phone: "919800000002", fullName: "Rahul Mehta" },
      { phone: "919800000003", fullName: "Own Values", variables: ["x", "y", "z"] },
    ]);
    expect(out).toEqual([
      { phone: "919800000001", fullName: "Asha Verma", variables: ["{name}", "Sun, 13 December 2026", "https://zoom.example/w/1?tk=a"] },
      { phone: "919800000002", fullName: "Rahul Mehta" },
      { phone: "919800000003", fullName: "Own Values", variables: ["x", "y", "z"] },
    ]);
  });
  it("finds a typed 10-digit number under its country-coded contact", async () => {
    const m = await detailsByPhone(["9800000001"]);
    expect(m.get("9800000001")?.attributes?.mc_join_url).toBe("https://zoom.example/w/1?tk=a");
  });
  it("throws when contacts can't be read, so the caller can hold people back", async () => {
    failRead = true;
    await expect(detailsByPhone(["919800000001"])).rejects.toBeTruthy();
  });
});
