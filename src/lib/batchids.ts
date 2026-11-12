// Which batches a broadcast audience names. Pure and on its own, so the send
// path, the scheduler and the preview all read an audience the same way, and a
// test that fakes the store does not have to fake this too.

/** Most batches one broadcast may combine. */
export const MAX_AUDIENCE_BATCHES = 20;

/**
 * The batches an audience names, in the order picked, without repeats.
 *
 * `batchIds` is the list; `batchId` is the single batch every audience stored
 * before multi-batch sends used, and is still read so those keep working.
 */
export function audienceBatchIds(a: { batchId?: string | null; batchIds?: unknown } | null | undefined): string[] {
  const list = Array.isArray(a?.batchIds) ? a!.batchIds : [];
  const all = [...list, a?.batchId].filter((x): x is string => typeof x === "string" && !!x.trim()).map(x => x.trim());
  return [...new Set(all)];
}
