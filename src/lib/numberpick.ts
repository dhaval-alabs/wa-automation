// Which number a WhatsApp picker starts on.
//
// "Default" with no primary number means the deployment's own number (the
// META_WA_* env line), which belongs to the company: no other business may
// send from it or read its templates (platformcreds.ts). So for a business
// that cannot use it, offering "default" is offering something that fails —
// MindBird.in's Templates screen did exactly that on 10 Dec. Such a business
// starts on its own number instead.

export interface PickableNumber { id: string; isDefault: boolean; active: boolean }

/**
 * @param deploymentNumber whether THIS business may use the deployment's own
 *   number: true (the company), false (anyone else), null (not known yet).
 * @returns `pick` — the number to select when nothing is chosen yet (null =
 *   leave it); `offerDeployment` — whether a blank "default" option still means
 *   something usable.
 */
export function startingNumber(numbers: PickableNumber[], deploymentNumber: boolean | null): { pick: string | null; offerDeployment: boolean } {
  const primary = numbers.find(n => n.isDefault && n.active);
  if (primary) return { pick: primary.id, offerDeployment: false };
  if (deploymentNumber === false) {
    const own = numbers.find(n => n.active);
    return { pick: own?.id ?? null, offerDeployment: false };
  }
  return { pick: null, offerDeployment: true };
}
