// Which number a WhatsApp picker starts on (10 Dec).
//
// MindBird.in connected its own number but did not mark it primary, so the
// Templates picker sat on "Number: default — set up in System setup". That
// "default" is the deployment's own number — the company's — which no other
// business may use, so the screen said "Missing META_WA_ACCESS_TOKEN /
// META_WA_WABA_ID". A business that cannot use the deployment's number must
// start on its own.
import { describe, it, expect } from "vitest";
import { startingNumber } from "../numberpick";

const n = (id: string, over: Partial<{ isDefault: boolean; active: boolean }> = {}) => ({ id, isDefault: false, active: true, ...over });

describe("startingNumber", () => {
  it("the primary number when there is one", () => {
    expect(startingNumber([n("a"), n("b", { isDefault: true })], true)).toEqual({ pick: "b", offerDeployment: false });
    expect(startingNumber([n("a"), n("b", { isDefault: true })], false)).toEqual({ pick: "b", offerDeployment: false });
  });

  it("a business that can't use the deployment's number starts on its own first active number", () => {
    expect(startingNumber([n("off", { active: false }), n("mine")], false)).toEqual({ pick: "mine", offerDeployment: false });
  });

  it("the company (deployment number available) keeps the default option", () => {
    expect(startingNumber([n("a")], true)).toEqual({ pick: null, offerDeployment: true });
  });

  it("while it is still unknown whose number the deployment's is, nothing is picked", () => {
    expect(startingNumber([n("a")], null)).toEqual({ pick: null, offerDeployment: true });
  });

  it("no usable number at all: nothing to pick, and the deployment's is not offered to a business that can't use it", () => {
    expect(startingNumber([n("off", { active: false })], false)).toEqual({ pick: null, offerDeployment: false });
    expect(startingNumber([], false)).toEqual({ pick: null, offerDeployment: false });
  });

  it("an inactive primary is not picked", () => {
    expect(startingNumber([n("p", { isDefault: true, active: false }), n("mine")], false)).toEqual({ pick: "mine", offerDeployment: false });
  });
});
