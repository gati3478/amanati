// carriers.ts: the carriers whose own tracker shows the code of the carrier they handed a parcel on to. Pure.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { carrierOf } from "../plugin/skills/amanati/scripts/core/carriers.ts";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";

// tests/fixtures/yuntrack-query.json: invented values, shaped after a live answer of 21-12-2026.
const BODY = readFileSync(join(import.meta.dir, "fixtures", "yuntrack-query.json"), "utf8");
const CODE = "YT2600000000000001";
const NEXT = "SWX260000000000000099";

// The fixture with its one entry's Id and TrackInfo fields changed.
const answer = (trackInfo: Record<string, unknown>, id = CODE): string => {
  const live = JSON.parse(BODY);
  live.ResultList[0].Id = id;
  live.ResultList[0].TrackInfo = { ...live.ResultList[0].TrackInfo, ...trackInfo };
  return JSON.stringify(live);
};

describe("YunExpress", () => {
  const yun = carrierOf(CODE)!;

  test("its tracker page, and the request whose answer the page reads", () => {
    expect(yun.name).toBe("YunExpress");
    if (!("page" in yun)) {
      throw new Error("YunExpress's tracker is a page");
    }

    expect(yun.page(CODE)).toBe("https://www.yuntrack.com/parcelTracking?id=YT2600000000000001");
    expect(yun.answer).toBe("https://services.yuntrack.com/Track/Query*");
  });

  test("an answer that names the last-mile carrier's code is a hand-off: that code, and the carrier the note names", () => {
    expect(yun.read(BODY, CODE)).toEqual({ code: CODE, carrier: "YunExpress", next: NEXT, nextCarrier: "US SWIFTX" });
    // Found by its waybill number too, and with no note the carrier is not named.
    expect(yun.read(answer({ AdditionalNotes: "" }, "CST2600000000000001"), CODE)).toEqual({
      code: CODE,
      carrier: "YunExpress",
      next: NEXT,
      nextCarrier: null,
    });
  });

  test("a code it still carries, or whose tracking number is the code itself, was not handed on", () => {
    expect(yun.read(answer({ TrackingNumber: "" }), CODE)).toBeNull();
    expect(yun.read(answer({ TrackingNumber: CODE.toLowerCase() }), CODE)).toBeNull();
  });

  test("an answer not of that shape (a captcha, a page that changed) is a ParcelError naming YunExpress and what was missing", () => {
    const refused = (body: string): ParcelError => {
      try {
        yun.read(body, CODE);
      } catch (e) {
        return e as ParcelError;
      }

      throw new Error("read did not refuse");
    };

    for (const [body, missing] of [
      ["<html>Please verify you are human</html>", /not JSON/],
      [JSON.stringify({ Code: 403 }), /ResultList/],
      [JSON.stringify({ ResultList: [] }), /no parcel …0001/],
      [answer({ WaybillNumber: "YT2600000000000002" }, "YT2600000000000002"), /no parcel …0001/],
      [JSON.stringify({ ResultList: [{ Id: CODE }] }), /TrackInfo/],
    ] as const) {
      const e = refused(body);
      expect(e).toBeInstanceOf(ParcelError);
      expect(e.message).toContain("YunExpress");
      expect(e.message).toMatch(missing);
    }
  });
});

// tests/fixtures/shipbob-tracking.json: invented values, shaped after a live answer of 22-12-2026.
describe("ShipBob", () => {
  const SB_BODY = readFileSync(join(import.meta.dir, "fixtures", "shipbob-tracking.json"), "utf8");
  const SB = "SBTESTAAAA0000001";
  const SB_NEXT = "SPXPHL260000000099";
  const ship = carrierOf(SB)!;
  const changed = (fields: Record<string, unknown>): string => JSON.stringify({ ...JSON.parse(SB_BODY), ...fields });

  test("its tracker is a plain request, no page to open: ShipBob's own tracking API, by the code", () => {
    expect(ship.name).toBe("ShipBob");
    expect("request" in ship && ship.request(SB)).toBe("https://api.shipbob.com/tracking/api/v1/tracking/SBTESTAAAA0000001");
    expect("page" in ship).toBe(false);
  });

  test("an answer that names the last-mile carrier's code is a hand-off: that code, and the last-mile carrier", () => {
    expect(ship.read(SB_BODY, SB)).toEqual({ code: SB, carrier: "ShipBob", next: SB_NEXT, nextCarrier: "SpeedX" });
    expect(ship.read(changed({ lastmile_carrier: "" }), SB)).toEqual({ code: SB, carrier: "ShipBob", next: SB_NEXT, nextCarrier: null });
  });

  test("a parcel no last-mile carrier has taken, or whose carrier's code is its own, was not handed on", () => {
    expect(ship.read(changed({ carrier_tracking_number: null }), SB)).toBeNull();
    expect(ship.read(changed({ carrier_tracking_number: "" }), SB)).toBeNull();
    expect(ship.read(changed({ carrier_tracking_number: SB.toLowerCase() }), SB)).toBeNull();
  });

  test("an empty answer (ShipBob's for a code it does not know), or one not of that shape, is a ParcelError naming ShipBob", () => {
    for (const [body, missing] of [
      ["", /knows no parcel …0001/],
      ["<html>Please verify you are human</html>", /not JSON/],
      [JSON.stringify([]), /is for no parcel …0001/],
      [changed({ tracking_id: "SBTESTAAAA0000002" }), /is for no parcel …0001/],
    ] as const) {
      let refused: unknown = null;
      try {
        ship.read(body, SB);
      } catch (e) {
        refused = e;
      }

      expect(refused).toBeInstanceOf(ParcelError);
      expect((refused as Error).message).toContain("ShipBob");
      expect((refused as Error).message).toMatch(missing);
    }
  });
});

test("a code no carrier in the table reads has none: YunExpress's is YT and 16 digits, ShipBob's SB and 15 letters or digits, spaces and case aside", () => {
  expect(carrierOf("yt 2600 0000 0000 0001")?.name).toBe("YunExpress");
  expect(carrierOf("sbtest aaaa0000001")?.name).toBe("ShipBob");
  for (const code of [
    "YT260000000000001",
    "YT26000000000000012",
    "XT2600000000000001",
    NEXT,
    "SBTESTAAAA000001",
    "SBTESTAAAA00000012",
    "SPXPHL260000000099",
    "",
    null,
  ]) {
    expect(carrierOf(code)).toBeNull();
  }
});
