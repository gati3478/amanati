// boxetteView: a parcel from Boxette's list as the forwarder-neutral view sync and the dashboard read.

import { expect, test } from "bun:test";
import { boxetteView, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";

const listed = (over: Partial<ListedParcel>): ListedParcel => ({
  shipmentId: 4,
  commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
  onlineShop: "www.Shop.example",
  declaredUsd: "12.50",
  isDeclared: true,
  services: [113, 209],
  trCode: " 1z999aa1 ",
  description: "",
  shipmentTypeId: 3,
  isPaid: null,
  isDetainedAtCustoms: false,
  commonStatusDate: null,
  receiveTcountryExpectedDate: null,
  ...over,
});

test("the fields map to the view, named for what they mean", () => {
  expect(boxetteView(listed({ isPaid: null, commonStatusDate: { date: "2026-11-12 09:30:00.000000" } }))).toEqual({
    forwarder: "boxette",
    id: 4,
    track: "1Z999AA1",
    shop: "www.Shop.example",
    stage: "expected",
    declared: 1250,
    currency: "USD",
    freightPaid: null,
    heldAtCustoms: false,
    notDeclared: false,
    splitFlights: true,
    readyForPickup: false,
    since: "2026-11-12",
    declareHint: "declare it with `update 4`",
    // A box another carrier took over arrives under its code as a new parcel: its fix names both ids.
    handoffCommand: "boxette.ts update {id} spec.json --replaces {advance}",
  });
});

// The day Boxette expects a parcel in Tbilisi, from its flight on, and the day it got there.
test("the expected day and the landing day, when Boxette's list gives them", () => {
  const v = boxetteView(
    listed({
      commonStatusCode: "COMMON_STATUS_DELIVERED",
      receiveTcountryExpectedDate: { date: "2026-11-30 00:00:00.000000" },
      readyForPickupDate: { date: "2026-11-28 14:10:00.000000" },
    }),
  );
  expect(v).toMatchObject({ eta: "2026-11-30", landed: "2026-11-28" });
  expect(boxetteView(listed({ receiveTcountryExpectedDate: null }))).not.toContainAnyKeys(["eta", "landed"]);
  // At Boxette's Tbilisi office the parcel has landed, though its stage is still transit: its status's day is the landing.
  const office = boxetteView(
    listed({ commonStatusCode: "COMMON_STATUS_RECEIVED_OUTSTOCK", commonStatusDate: { date: "2026-11-28 11:00:00.000000" } }),
  );
  expect(office).toMatchObject({ stage: "transit", since: "2026-11-28", landed: "2026-11-28" });
});

test("each status has its stage; delivered is its own; an unknown one still shows", () => {
  const stageOf = (code: string) => boxetteView(listed({ commonStatusCode: code })).stage;
  expect(stageOf("COMMON_STATUS_PROCESSED_AT_THE_INSTOCK")).toBe("warehouse");
  expect(stageOf("COMMON_STATUS_SHIPPED_FROM_FCOUNTRY")).toBe("transit");
  expect(stageOf("COMMON_STATUS_READY_FOR_PICKUP")).toBe("arrived");
  expect(stageOf("COMMON_STATUS_DELIVERED")).toBe("delivered");
  expect(stageOf("COMMON_STATUS_SOMETHING_NEW")).toBe("something_new");
});

test("ready for pick-up, held, undeclared, paid", () => {
  const v = boxetteView(
    listed({
      commonStatusCode: "COMMON_STATUS_READY_FOR_PICKUP",
      isPaid: true,
      isDetainedAtCustoms: true,
      isDeclared: false,
      declaredUsd: null,
    }),
  );
  expect(v).toMatchObject({ readyForPickup: true, freightPaid: true, heldAtCustoms: true, notDeclared: true, declared: null });
});

test("the customs line merges the sources' rates; none, or two different limits, is said plainly", async () => {
  const { mergeLines } = await import("../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts");
  expect(
    mergeLines([
      { limitGel: 300, rates: { USD: 2.7 } },
      { limitGel: 300, rates: { EUR: 2.9, USD: 2.71 } },
    ]),
  ).toEqual({ limitGel: 300, rates: { USD: 2.7, EUR: 2.9 } });
  expect(() => mergeLines([])).toThrow("no forwarder gave a customs limit");
  expect(() =>
    mergeLines([
      { limitGel: 300, rates: {} },
      { limitGel: 200, rates: {} },
    ]),
  ).toThrow("the forwarders disagree on the customs limit: 300, 200 GEL");
});
