// Offline tests for sheet-model.ts on reads in the Sheets connector's own shape: values from the
// range's first cell, trailing empty cells dropped, numbers as ka_GE text.

import { describe, expect, test } from "bun:test";
import { INCOMING_COLUMNS, kaNumber, parseIncoming, parsePlanner, SheetError, toCells } from "../scripts/sheet-model.ts";

const read = await Bun.file(new URL("./fixtures/planner-read.json", import.meta.url)).json();

describe("parsePlanner", () => {
  test("blocks by title and header, each ended at its total row, rows numbered from the range", () => {
    const { blocks } = parsePlanner(read);
    expect(blocks.map((b) => [b.month, b.year, b.titleRow, b.rows.map((r) => r.row)])).toEqual([
      [11, 2026, 2, [4, 5]],
      [12, 2026, 10, [12, 13]],
    ]);
  });

  test("a row's fields, padded to P; a blank quantity is 1", () => {
    const [, dec] = parsePlanner(read).blocks;
    expect(dec.rows[0]).toEqual({
      row: 12, name: "Gift Drop", price: 120000, gel: 311208, vat: 11336, freight: 5783, owed: 68987,
      currency: "$", type: "📦 იმპორტი", qty: 1, state: "💰", lane: "", tag: "MoMA", key: "store.moma.org #M1 /1",
    });
    expect(dec.rows[1]).toMatchObject({ row: 13, name: "Soap Set", price: 3999, qty: 2, state: "", tag: "", key: "" });
  });

  test("a row's GEL columns: C, H, K and L", () => {
    const [, dec] = parsePlanner(read).blocks;
    expect(dec.rows[0]).toMatchObject({ gel: 311208, vat: 11336, freight: 5783, owed: 68987 });
    expect(dec.rows[1]).toMatchObject({ gel: 10371, vat: null, freight: null, owed: null });
  });

  test("a block's summary: what is owed, planned and spent, null where a row is blank or missing", () => {
    const [nov, dec] = parsePlanner(read).blocks;
    expect(nov.summary).toEqual({ owed: 48705, planned: 48705, spend: 48705 });
    expect(dec.summary).toEqual({ owed: 68987, planned: null, spend: null });
    const values = read.values.map((r: string[]) => [...r]);
    values[6] = ["სრული ჯამი"];
    expect(parsePlanner({ ...read, values }).blocks[0].summary.planned).toBeNull();
  });

  // A keyed row moved out of its month: the import errors on its key, so sync must not insert it.
  test("a key outside every block is reported as stray", () => {
    const values = read.values.map((r: string[]) => [...r]);
    values[8] = ["Lost Row", "", "", "", "", "", "", "", "", "", "", "", "", "", "shop.example #Z9 /1"];
    expect(parsePlanner({ ...read, values }).stray).toEqual([{ row: 9, key: "shop.example #Z9 /1" }]);
  });

  test("a read that does not start at B1 is refused, naming the range", () => {
    expect(() => parsePlanner({ ...read, range: "Planner!B2:P400" })).toThrow(SheetError);
    expect(() => parsePlanner({ ...read, range: "Planner!A1:P400" })).toThrow(/Planner!A1:P400/);
    expect(() => parsePlanner({ ...read, range: "Planner!B1:K400" })).toThrow(/through column P/);
  });

  // The connector drops trailing empty rows, so an answer as long as its range may be clipped; the
  // live read of 17-11-2026 (B1:P130) ended inside January.
  test("a read that may be cut short is refused", () => {
    expect(() => parsePlanner({ ...read, range: "Planner!B1:P14" })).toThrow(/cut short/);
    expect(() => parsePlanner({ ...read, values: read.values.slice(0, -1) })).toThrow(/inside the დეკემბერი block/);
  });

  test("a year that cannot be one is refused", () => {
    const values = read.values.map((r: string[]) => [...r]);
    values[9][14] = "0";
    expect(() => parsePlanner({ ...read, values })).toThrow(/row 10/);
  });

  test("an amount that is not ka_GE text is refused, naming its row", () => {
    const values = read.values.map((r: string[]) => [...r]);
    values[12][2] = "39.99";
    expect(() => parsePlanner({ ...read, values })).toThrow(/row 13/);
  });

  test("a title without a year is refused, naming its row", () => {
    const values = read.values.map((r: string[]) => [...r]);
    values[9] = ["დეკემბერი"];
    expect(() => parsePlanner({ ...read, values })).toThrow(/row 10/);
  });

  test("anything but a connector read is refused", () => {
    expect(() => parsePlanner({ values: [] } as never)).toThrow(SheetError);
    expect(() => parsePlanner({ range: "Planner!B1:P2", values: "x" } as never)).toThrow(SheetError);
  });
});

describe("kaNumber", () => {
  test("ka_GE text to cents", () => {
    expect(kaNumber("1 500,00")).toBe(150000);
    expect(kaNumber("1 500,00")).toBe(150000);
    expect(kaNumber("39,99")).toBe(3999);
    expect(kaNumber("65")).toBe(6500);
    expect(kaNumber("")).toBeNull();
    expect(kaNumber("—")).toBeNull();
    expect(kaNumber("-5,00")).toBe(-500);
    expect(kaNumber("14,999")).toBeNull();
  });
});

describe("parseIncoming", () => {
  const incoming = {
    range: "Incoming!A1:N40",
    values: [
      ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied"],
      ["a.com #1 /1", "", "", "", "", "", "", "", "", "💰", "", "", "updated row 9", "2026-11-16 20:48"],
      ["a.com #1 /2", "", "", "", "", "", "", "2026", "12", "", "", "T"],
      ["a.com #2 /1", "", "", "", "", "", "", "", "", "", "", "", "error: no month block", ""],
      ["a.com #3 /1", "", "", "", "", "", "", "2027", "1", "", "", "", "pending: no month block for 2027-01", ""],
      ["a.com #4 /1", "", "", "", "", "", "", "", "", "", "", "", "refused: run Rebuild All Months first", ""],
    ],
  };

  test("records with their rows; applied from column N; year and month from H and I; errored and held from M", () => {
    expect(parseIncoming(incoming)).toEqual([
      { row: 2, key: "a.com #1 /1", applied: true, result: "updated row 9", tag: "", year: null, month: null, errored: false, held: false },
      { row: 3, key: "a.com #1 /2", applied: false, result: "", tag: "T", year: 2026, month: 12, errored: false, held: false },
      { row: 4, key: "a.com #2 /1", applied: false, result: "error: no month block", tag: "", year: null, month: null, errored: true, held: false },
      { row: 5, key: "a.com #3 /1", applied: false, result: "pending: no month block for 2027-01", tag: "", year: 2027, month: 1, errored: false, held: true },
      { row: 6, key: "a.com #4 /1", applied: false, result: "refused: run Rebuild All Months first", tag: "", year: null, month: null, errored: false, held: true },
    ]);
  });

  test("a read that does not start at A1 with the header is refused", () => {
    expect(() => parseIncoming({ ...incoming, range: "Incoming!A2:N40" })).toThrow(SheetError);
    expect(() => parseIncoming({ ...incoming, values: incoming.values.slice(1) })).toThrow(/header/);
  });
});

describe("Incoming's layout", () => {
  test("a record's fields as cells A–L, blank where unset", () => {
    expect(INCOMING_COLUMNS).toEqual(["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag"]);
    expect(toCells({ key: "k", status: "📦" })).toEqual(["k", "", "", "", "", "", "", "", "", "📦", "", ""]);
  });
});
