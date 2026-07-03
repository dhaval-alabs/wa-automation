// Welcome + away message settings — shared by the settings API and the webhook.

import { getSetting, setSetting } from "./store";

// ── AI auto-replies master switch ─────────────────────────────────────────────
// ONE global toggle that silences the AI assistant everywhere — WhatsApp,
// Instagram, Messenger, web chat AND the AI follow-up nudges. Chatbot flows,
// welcome/away messages and human agents keep working. Default ON. Only a human
// flips this (the AI/system never disables itself).
export async function isAiEnabled(): Promise<boolean> {
  return (await getSetting<{ enabled?: boolean }>("ai_replies", {})).enabled !== false;
}
export async function setAiEnabled(enabled: boolean): Promise<void> {
  await setSetting("ai_replies", { enabled: enabled === true });
}

export interface WelcomeSetting { enabled: boolean; text: string }
export interface AwaySetting {
  enabled: boolean;
  text: string;
  startHour: number;        // working hours start (0-23), in tzOffsetMinutes timezone
  endHour: number;          // working hours end (exclusive)
  tzOffsetMinutes: number;  // e.g. 330 = IST
}

export const WELCOME_DEFAULT: WelcomeSetting = {
  enabled: false,
  text: "Hi! 👋 Thanks for reaching out. Ask us anything — our assistant replies instantly, and a team member is always close by.",
};

export const AWAY_DEFAULT: AwaySetting = {
  enabled: false,
  text: "Thanks for your message! Our team is available 10:00–19:00 IST. Our AI assistant can still help you right away — just ask your question.",
  startHour: 10,
  endHour: 19,
  tzOffsetMinutes: 330,
};

export async function getWelcomeSetting(): Promise<WelcomeSetting> {
  return { ...WELCOME_DEFAULT, ...(await getSetting<Partial<WelcomeSetting>>("welcome", {})) };
}

export async function getAwaySetting(): Promise<AwaySetting> {
  return { ...AWAY_DEFAULT, ...(await getSetting<Partial<AwaySetting>>("away", {})) };
}

export function isOutsideWorkingHours(s: AwaySetting, now = new Date()): boolean {
  const local = new Date(now.getTime() + s.tzOffsetMinutes * 60000);
  const hour = local.getUTCHours();
  return s.startHour < s.endHour
    ? hour < s.startHour || hour >= s.endHour
    : hour < s.startHour && hour >= s.endHour;   // overnight window (e.g. 22-6)
}
