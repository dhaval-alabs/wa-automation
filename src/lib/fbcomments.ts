// Facebook comment-to-DM rules — ManyChat-style automation.
//
// Each rule watches Page-post comments (optionally on ONE specific post,
// optionally gated by a keyword) and, on a match, sends the commenter a single
// private reply / DM (the comment is the opt-in — Meta allows exactly one
// private reply per comment). A rule may also post a public reply and attach a
// link button to the DM. Mirrors igcomments.ts, minus the follow-gate.

import { db } from "./supabase";
import { getChannel } from "./channels";
import { workspaceId } from "./workspace";

// ── Whose rules ───────────────────────────────────────────────────────────────
//
// Every rule read and write names the business it is for. The company runs on
// the unconfined service client (tenantcontext.ts runAsCompany), and with
// enforcement off everybody does — so the company's webhook matched ANOTHER
// business's rules: one with no account (channel_id null, "any account") sent
// its DM from the company's Facebook Page to whoever commented on the company's
// posts, and bumped its match counter, which that business can read as a
// measure of the company's comment volume.
//
// workspace.ts workspaceId(): the context's tenant, else the caller recorded
// for this request, else the company (the company's own webhook with
// enforcement off, where every row is the company's by the column default).
// A rule with no account therefore means "any of THIS business's accounts".
const ruleOwner = (): string => workspaceId();

/** A rule was pointed at an account that is not one of this business's. */
export class RuleChannelError extends Error {}

/**
 * The account a rule may be bound to: null (any of this business's), or one of
 * this business's own Facebook Pages. Anything else is refused — a rule bound to
 * another business's account would never fire for this one, and would fire
 * the other way round if it ever were read unscoped.
 */
export async function checkRuleChannel(channelId: string | null | undefined): Promise<string | null> {
  if (!channelId) return null;
  const ch = await getChannel(channelId);
  if (!ch || ch.tenantId !== ruleOwner() || ch.kind !== "messenger") {
    throw new RuleChannelError("That Facebook Page is not one of this workspace's accounts.");
  }
  return ch.id;
}

export interface FbCommentRule {
  id: string;
  channelId: string | null;
  name: string;
  enabled: boolean;
  postId: string | null;        // null = all posts
  postCaption: string | null;
  postPermalink: string | null;
  postThumbnail: string | null;
  keyword: string | null;       // null/'' = any comment
  dmMessage: string;
  buttonLabel: string | null;
  buttonUrl: string | null;
  publicReply: string | null;   // optional public comment reply
  matchCount: number;
  createdAt: string;
}

function mapRule(r: Record<string, unknown>): FbCommentRule {
  return {
    id: r.id as string,
    channelId: (r.channel_id as string | null) ?? null,
    name: (r.name as string) ?? "",
    enabled: (r.enabled as boolean) ?? true,
    postId: (r.post_id as string | null) ?? null,
    postCaption: (r.post_caption as string | null) ?? null,
    postPermalink: (r.post_permalink as string | null) ?? null,
    postThumbnail: (r.post_thumbnail as string | null) ?? null,
    keyword: (r.keyword as string | null) ?? null,
    dmMessage: (r.dm_message as string) ?? "",
    buttonLabel: (r.button_label as string | null) ?? null,
    buttonUrl: (r.button_url as string | null) ?? null,
    publicReply: (r.public_reply as string | null) ?? null,
    matchCount: (r.match_count as number) ?? 0,
    createdAt: r.created_at as string,
  };
}

export async function listCommentRules(): Promise<FbCommentRule[]> {
  const { data } = await db().from("wa_fb_comment_rules").select("*").eq("tenant_id", ruleOwner()).order("created_at", { ascending: false });
  return (data ?? []).map(r => mapRule(r as Record<string, unknown>));
}

export interface CommentRuleInput {
  id?: string;
  channelId?: string | null;
  name?: string;
  enabled?: boolean;
  postId?: string | null;
  postCaption?: string | null;
  postPermalink?: string | null;
  postThumbnail?: string | null;
  keyword?: string | null;
  dmMessage: string;
  buttonLabel?: string | null;
  buttonUrl?: string | null;
  publicReply?: string | null;
}

export async function saveCommentRule(input: CommentRuleInput): Promise<FbCommentRule> {
  const channelId = await checkRuleChannel(input.channelId);
  const owner = ruleOwner();
  const row = {
    channel_id: channelId,
    name: (input.name ?? "").trim(),
    enabled: input.enabled ?? true,
    post_id: input.postId || null,
    post_caption: input.postCaption ?? null,
    post_permalink: input.postPermalink ?? null,
    post_thumbnail: input.postThumbnail ?? null,
    keyword: input.keyword?.trim() || null,
    dm_message: input.dmMessage.trim(),
    button_label: input.buttonLabel?.trim() || null,
    button_url: input.buttonUrl?.trim() || null,
    public_reply: input.publicReply?.trim() || null,
  };
  const q = input.id
    ? db().from("wa_fb_comment_rules").update(row).eq("id", input.id).eq("tenant_id", owner).select().single()
    // Filed under the business explicitly: with enforcement off the column
    // default is the company, which would make this business's rule the company's.
    : db().from("wa_fb_comment_rules").insert({ ...row, tenant_id: owner }).select().single();
  const { data, error } = await q;
  if (error) throw error;
  return mapRule(data as Record<string, unknown>);
}

export async function deleteCommentRule(id: string): Promise<void> {
  const { error } = await db().from("wa_fb_comment_rules").delete().eq("id", id).eq("tenant_id", ruleOwner());
  if (error) throw error;
}

// Find the best rule for an incoming comment. Post-specific rules win over
// all-posts rules; among those, a keyword rule wins over a catch-all. Returns
// null when nothing matches (so most comments get no DM — anti-spam default).
export async function matchCommentRule(text: string, postId: string | null, channelId?: string | null): Promise<FbCommentRule | null> {
  const rules = (await listCommentRules()).filter(r => r.enabled && r.dmMessage);
  const lc = text.toLowerCase();
  const keywordOk = (r: FbCommentRule) => !r.keyword || lc.includes(r.keyword.toLowerCase());
  const postOk = (r: FbCommentRule) => !r.postId || r.postId === postId;
  // A rule bound to a Page only fires for that Page; null = any Page.
  const channelOk = (r: FbCommentRule) => !r.channelId || !channelId || r.channelId === channelId;
  const candidates = rules.filter(r => channelOk(r) && postOk(r) && keywordOk(r));
  if (!candidates.length) return null;
  // Rank: Page-bound first, then specific post, then has-keyword, then recent.
  candidates.sort((a, b) => {
    const ac = a.channelId ? 0 : 1, bc = b.channelId ? 0 : 1;
    if (ac !== bc) return ac - bc;
    const ap = a.postId ? 0 : 1, bp = b.postId ? 0 : 1;
    if (ap !== bp) return ap - bp;
    const ak = a.keyword ? 0 : 1, bk = b.keyword ? 0 : 1;
    if (ak !== bk) return ak - bk;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
  return candidates[0];
}

// Idempotency guard: returns true the FIRST time a comment is seen, false on
// redeliveries — so a comment can never trigger two DMs.
export async function claimComment(commentId: string, ruleId: string | null): Promise<boolean> {
  const { error } = await db().from("wa_fb_comment_log").insert({ comment_id: commentId, rule_id: ruleId });
  if (error) return false; // unique violation = already handled
  return true;
}

export async function bumpRuleMatch(id: string, current: number): Promise<void> {
  await db().from("wa_fb_comment_rules").update({ match_count: current + 1 }).eq("id", id).eq("tenant_id", ruleOwner()).then(() => {}, () => {});
}

export async function getCommentRule(id: string): Promise<FbCommentRule | null> {
  const { data } = await db().from("wa_fb_comment_rules").select("*").eq("id", id).eq("tenant_id", ruleOwner()).maybeSingle();
  return data ? mapRule(data as Record<string, unknown>) : null;
}
