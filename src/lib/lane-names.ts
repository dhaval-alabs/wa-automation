// The names of the two funnels and their stages, and what each stage is for.
//
// Split out of lanes.ts because the portal shows them: lanes.ts reads the
// database to decide a lead's lane, and importing it from a client component
// pulled the whole server data layer (store.ts) into the browser bundle. This
// module imports nothing, so it is safe on either side.

/** The two lanes that run a funnel. ops has no funnel yet; api has no inbox. */
export const LANES = ["marketing", "sales"] as const;
export type Lane = (typeof LANES)[number];

export const AIDA_STAGES = ["attention", "interest", "desire", "action", "retention"] as const;
export type AidaStage = (typeof AIDA_STAGES)[number];

/** What each stage is FOR, in the words an operator would use. */
export const AIDA_LABELS: Record<AidaStage, { label: string; job: string }> = {
  attention: { label: "Attention", job: "Get a stranger to start a conversation." },
  interest:  { label: "Interest",  job: "Hold them — answer the question they actually came with." },
  desire:    { label: "Desire",    job: "Make them want it. Proof, outcomes, alumni, scarcity." },
  action:    { label: "Action",    job: "Ask for the decision — book the call, take the seat." },
  retention: { label: "Retention", job: "After they join: onboarding, referrals, the next course." },
};

export const isLane = (v: unknown): v is Lane => typeof v === "string" && (LANES as readonly string[]).includes(v);
export const isAidaStage = (v: unknown): v is AidaStage =>
  typeof v === "string" && (AIDA_STAGES as readonly string[]).includes(v);
