// A sent message's name as a person reads it (History, 4 Dec).
//
// Rule sends are stored as "API rule: <name>"; the Broadcast screen calls them
// Automatic messages, so History does too. A bare template name
// ("mc_complete_registration") reads as words. A name someone typed is left
// exactly as they typed it.
export function campaignTitle(name: string): string {
  const n = (name ?? "").trim();
  if (!n) return "";
  if (/^API rule:\s*/i.test(n)) return n.replace(/^API rule:\s*/i, "Automatic message: ");
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/i.test(n)) {
    const s = n.replace(/_+/g, " ");
    return s[0].toUpperCase() + s.slice(1);
  }
  return n;
}
