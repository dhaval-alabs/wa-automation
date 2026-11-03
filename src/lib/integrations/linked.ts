// Tools a business connects so Mindbird can USE them, rather than to send us
// events or to be told about ours: Google Calendar, which a flow's "Book a
// slot" step reads and books into. They have only a connect step — a live
// check that Mindbird can reach what the business shared — and no webhook.

import { connectCalendar } from "./google/calendar";

export interface LinkedProvider {
  connect(ctx: { config: Record<string, string> }): Promise<{ ok: boolean; detail: string; config?: Record<string, string> }>;
}

export const LINKED_PROVIDERS: Record<string, LinkedProvider> = {
  google_calendar: { connect: ({ config }) => connectCalendar(config) },
};
