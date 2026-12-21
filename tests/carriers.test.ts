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

test("a code no carrier in the table reads has none: YunExpress's is YT and 16 digits, spaces and case aside", () => {
  expect(carrierOf("yt 2600 0000 0000 0001")?.name).toBe("YunExpress");
  for (const code of ["YT260000000000001", "YT26000000000000012", "XT2600000000000001", NEXT, "", null]) {
    expect(carrierOf(code)).toBeNull();
  }
});
