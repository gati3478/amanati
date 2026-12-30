// status-items.ts: what needs the user, from the forwarders' views, the ledger and the dismissals. Pure.

import { describe, expect, test } from "bun:test";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { lacking } from "./specs.ts";
import {
  FRESH_MS,
  handoffCandidates,
  type Handoff,
  itemLine,
  ledgerGaps,
  lookedHandoffs,
  nearLineItems,
  oneFixEach,
  parcelItems,
  rank,
  STAGE_AGE_DAYS,
  storedHandoffs,
  storedItems,
  type Item,
} from "../plugin/skills/amanati/scripts/core/status-items.ts";
import { saysShipped } from "../plugin/skills/amanati/scripts/mail/mail-words.ts";

const view = (id: number, over: Partial<ParcelView> = {}): ParcelView => ({
  forwarder: "boxette",
  id,
  track: null,
  shop: "a.com",
  stage: "transit",
  declared: 1000,
  currency: "USD",
  freightPaid: null,
  heldAtCustoms: false,
  notDeclared: false,
  splitFlights: true,
  readyForPickup: false,
  since: null,
  ...over,
});
const entry = {
  at: "x",
  forwarder: "boxette",
  parcel: 1,
  event: "create",
  trackCode: null,
  currency: "USD",
  declared: 1000,
  lines: [],
} as LedgerEntry;

// No parcel on record: the day a forwarder gives is the only one.
const NONE: ReadonlyMap<string, string> = new Map();

describe("ledgerGaps", () => {
  test("a live parcel the ledger lacks is raised; filed, delivered or dismissed ones are not", () => {
    const views = [view(1), view(2, { shop: "moma.org", since: "2026-11-10" }), view(3, { stage: "delivered" }), view(4)];
    const items = ledgerGaps(views, new Map([["boxette:1", entry]]), [
      { at: "x", event: "not-filed", forwarder: "boxette", parcel: 4, reason: "r" },
    ]);
    expect(items.map(itemLine)).toEqual([
      "parcel 2 (moma.org): no order on record — `boxette.ts ledger-add` its lines, or `ledger.ts dismiss boxette:2 --reason …`",
    ]);
    // The hint names the parcel's own forwarder: its command records the lines, its key dismisses it.
    expect(itemLine(ledgerGaps([view(7, { forwarder: "usa2georgia" })], new Map(), [])[0]!)).toContain(
      "`usa2georgia.ts ledger-add` its lines, or `ledger.ts dismiss usa2georgia:7 --reason …`",
    );
    expect(items[0]).toMatchObject({
      kind: "ledger-gap",
      name: "parcel 2 (moma.org)",
      text: "no order on record",
      since: "2026-11-10",
      of: { forwarder: "boxette", parcel: 2 },
    });
  });

  // Camex lists a parcel declared before it arrived under another id than the arrived one.
  test("an arrived parcel whose track code a ledgered advance id holds is offered as that pair, at a forwarder that renumbers", () => {
    const advance = {
      ...entry,
      forwarder: "camex",
      parcel: 500,
      trackCode: "GN000000001GB",
      lines: [{ key: "s.co.uk #1 /1", title: "Book", qty: 1, paid: 4499, declared: 4499 }],
    };
    const arrived = view(20000001, {
      forwarder: "camex",
      track: "gn000000001gb",
      stage: "warehouse",
      shop: "s.co.uk",
      arrivalCommand: "camex.ts ledger-move",
    });
    const items = ledgerGaps([arrived], new Map([["camex:500", advance]]), []);
    expect(items.map(itemLine)).toEqual([
      "parcel 20000001 (s.co.uk): arrived as camex:500, declared before it reached the forwarder — `camex.ts ledger-move 500 20000001` moves its lines here (a preview until --yes)",
    ]);
    expect(items[0]).toMatchObject({ kind: "ledger-gap", of: { forwarder: "camex", parcel: 20000001 } });
    // Not a pair: another track code, a closed advance, another forwarder's entry, or a forwarder that never renumbers.
    const gap = "parcel 20000001 (s.co.uk): no order on record";
    expect(ledgerGaps([{ ...arrived, track: "GN000000002GB" }], new Map([["camex:500", advance]]), []).map(itemLine)[0]).toStartWith(gap);
    expect(ledgerGaps([arrived], new Map([["camex:500", { ...advance, event: "delete", lines: [] }]]), []).map(itemLine)[0]).toStartWith(
      gap,
    );
    expect(ledgerGaps([arrived], new Map([["boxette:500", { ...advance, forwarder: "boxette" }]]), []).map(itemLine)[0]).toStartWith(gap);
    expect(
      ledgerGaps([lacking<ParcelView>({ ...arrived, arrivalCommand: undefined })], new Map([["camex:500", advance]]), []).map(itemLine)[0],
    ).toStartWith(gap);
  });

  test("a sender dismissal names no parcel: it neither crashes nor quiets one", () => {
    const items = ledgerGaps([view(2)], new Map(), [{ at: "x", event: "not-filed", shop: "a.com", reason: "digital" }]);
    expect(items.map(itemLine)).toEqual([
      "parcel 2 (a.com): no order on record — `boxette.ts ledger-add` its lines, or `ledger.ts dismiss boxette:2 --reason …`",
    ]);
  });
});

// A box YunExpress carried as YT…, declared in advance at Boxette (listed as expected, ledgered),
// that reached Boxette under the last-mile carrier's code: listed as a second parcel, not declared.
describe("a parcel another carrier took over under a new code", () => {
  const HANDOFF_COMMAND = "boxette.ts update {id} spec.json --replaces {advance}";
  const CODE = "YT2600000000000001";
  const NEXT = "SWX260000000000000099";
  const declared = view(20000001, { stage: "expected", track: CODE, shop: "widgets.example", handoffCommand: HANDOFF_COMMAND });
  const arrived = view(20000002, { stage: "warehouse", track: NEXT, shop: null, notDeclared: true, handoffCommand: HANDOFF_COMMAND });
  const line = (key: string) => ({ key, title: "Widget", qty: 1, paid: 1500, declared: 1500 });
  const advance: LedgerEntry = {
    ...entry,
    parcel: 20000001,
    trackCode: CODE,
    lines: [line("widgets.example #5150 /1"), line("widgets.example #5150 /2")],
  };
  const ledger = new Map([["boxette:20000001", advance]]);
  const handoff: Handoff = { code: CODE, carrier: "YunExpress", next: NEXT, nextCarrier: "US SWIFTX" };

  describe("handoffCandidates", () => {
    test("an expected parcel's YunExpress code, while a parcel with no order on record waits at a forwarder that lists hand-offs", () => {
      expect(handoffCandidates([declared, arrived], ledger, [])).toEqual([CODE]);
      // Once each, as the tracker reads it.
      const twice = new Map([...ledger, ["boxette:20000003", { ...advance, parcel: 20000003, trackCode: "yt 2600 0000 0000 0001" }]]);
      expect(handoffCandidates([declared, view(20000003, { stage: "expected" }), arrived], twice, [])).toEqual([CODE]);
    });

    test("none with no such parcel: none unfiled, none live, one dismissed, one matched by its track code already, or a forwarder that lists none", () => {
      const filed = new Map([...ledger, ["boxette:20000002", { ...entry, parcel: 20000002 }]]);
      expect(handoffCandidates([declared, arrived], filed, [])).toEqual([]);
      expect(handoffCandidates([declared, { ...arrived, stage: "delivered" }], ledger, [])).toEqual([]);
      expect(
        handoffCandidates([declared, arrived], ledger, [
          { at: "x", event: "not-filed", forwarder: "boxette", parcel: 20000002, reason: "r" },
        ]),
      ).toEqual([]);
      const renumbered = { ...arrived, track: CODE, arrivalCommand: "boxette.ts ledger-move" };
      expect(handoffCandidates([declared, renumbered], ledger, [])).toEqual([]);
      expect(handoffCandidates([declared, lacking<ParcelView>({ ...arrived, handoffCommand: undefined })], ledger, [])).toEqual([]);
    });

    test("only an entry with lines, of that forwarder, whose parcel is listed as expected, with a code a carrier in the table reads", () => {
      expect(handoffCandidates([{ ...declared, stage: "warehouse" }, arrived], ledger, [])).toEqual([]);
      expect(handoffCandidates([arrived], ledger, [])).toEqual([]);
      expect(handoffCandidates([declared, arrived], new Map([["boxette:20000001", { ...advance, lines: [] }]]), [])).toEqual([]);
      expect(
        handoffCandidates([declared, arrived], new Map([["boxette:20000001", { ...advance, trackCode: "1Z9990001999" }]]), []),
      ).toEqual([]);
      const elsewhere = { ...advance, forwarder: "camex" };
      expect(handoffCandidates([{ ...declared, forwarder: "camex" }, arrived], new Map([["camex:20000001", elsewhere]]), [])).toEqual([]);
    });
  });

  describe("oneFixEach", () => {
    const DEFERS = 'its "arrived as" line says how it is declared';
    const OWN = "declare it with `update 20000002`";
    const at = Date.parse("2026-12-22T00:00:00Z");
    const declareOf = (items: Item[]) => oneFixEach(items).find((i) => i.kind === "declare")!;

    test("a parcel its ledger line files, by a hand-off or an advance id, is declared by that line's fix, not one of its own", () => {
      const own = { ...arrived, declareHint: OWN };
      expect(
        declareOf([...parcelItems([own], NONE, at, {}), ...ledgerGaps([declared, own], ledger, [], undefined, [handoff])]),
      ).toMatchObject({
        text: "NOT DECLARED",
        hint: DEFERS,
      });
      const renumbered = { ...own, track: CODE, arrivalCommand: "boxette.ts arrived" };
      expect(declareOf([...parcelItems([renumbered], NONE, at, {}), ...ledgerGaps([renumbered], ledger, [])]).hint).toBe(DEFERS);
    });

    // A review, 25-12-2026: the old parcel stays listed as expected until its declaration is moved.
    test("the parcel it arrived as is not asked about too, by a hand-off or an advance id; any other still is", () => {
      const old = { ...declared, since: null };
      const recorded = new Map([["boxette:20000001", "2026-10-01"]]);
      const stuck = (views: ParcelView[], gaps: Item[]) =>
        oneFixEach([...parcelItems(views, recorded, at, {}), ...gaps]).filter((i) => i.kind === "stuck").length;
      expect(stuck([old, arrived], ledgerGaps([old, arrived], ledger, [], undefined, [handoff]))).toBe(0);
      const renumbered = { ...arrived, track: CODE, arrivalCommand: "boxette.ts arrived" };
      expect(stuck([old, renumbered], ledgerGaps([old, renumbered], ledger, []))).toBe(0);
      expect(stuck([old, arrived], ledgerGaps([old, arrived], ledger, []))).toBe(1);

      // What its forwarder says of it is still said.
      const held = { ...old, heldAtCustoms: true };
      const said = oneFixEach([...parcelItems([held], recorded, at, {}), ...ledgerGaps([held, arrived], ledger, [], undefined, [handoff])]);
      expect(said.map((i) => i.kind)).toEqual(["customs", "ledger-gap"]);
    });

    test("with no pair, or another parcel's, its own fix stays", () => {
      const own = { ...arrived, declareHint: OWN };
      expect(declareOf([...parcelItems([own], NONE, at, {}), ...ledgerGaps([own], ledger, [])]).hint).toBe(OWN);
      const other = { ...own, id: 20000004 };
      expect(
        declareOf([...parcelItems([other], NONE, at, {}), ...ledgerGaps([declared, arrived], ledger, [], undefined, [handoff])]).hint,
      ).toBe(OWN);
    });
  });

  describe("ledgerGaps", () => {
    test("the parcel is named as the expected one its carrier handed on, with the fix: its spec from the shop's mail, filed onto it", () => {
      const items = ledgerGaps([declared, arrived], ledger, [], undefined, [handoff]);
      expect(items.map(itemLine)).toEqual([
        "parcel 20000002: arrived as boxette:20000001 (widgets.example #5150), which YunExpress handed to US SWIFTX under this code — build its spec from widgets.example's order mail (`mail.ts find --from widgets.example`), then `boxette.ts update 20000002 spec.json --replaces 20000001` (a preview until --yes)",
      ]);
      expect(items[0]).toMatchObject({ kind: "ledger-gap", name: "parcel 20000002", of: { forwarder: "boxette", parcel: 20000002 } });
    });

    test("each order once, and a carrier the tracker does not name is another carrier", () => {
      const two = { ...advance, lines: [...advance.lines, line("widgets.example #5151 /1")] };
      const items = ledgerGaps([arrived, declared], new Map([["boxette:20000001", two]]), [], undefined, [
        { ...handoff, nextCarrier: null },
      ]);
      expect(items[0]!.text).toBe(
        "arrived as boxette:20000001 (widgets.example #5150, widgets.example #5151), which YunExpress handed to another carrier under this code",
      );
    });

    test("a carrier's name holds no dash, and one that is only a dash is no name", () => {
      const by = (nextCarrier: string) => ledgerGaps([arrived, declared], ledger, [], undefined, [{ ...handoff, nextCarrier }])[0]!.text;
      expect(by("US \u2014 run x")).toContain("handed to US, run x under this code");
      expect(by("\u2014")).toContain("handed to another carrier under this code");
    });

    test("no match changes nothing: another code handed on, an entry without lines or of another forwarder, a forwarder that lists none", () => {
      const gapWith = (ledgered: Map<string, LedgerEntry>, handoffs: Handoff[], v = arrived) =>
        ledgerGaps([v, declared], ledgered, [], undefined, handoffs)[0];
      const plainGap = gapWith(ledger, [])!;
      expect(plainGap.text).toBe("no order on record");
      expect(gapWith(ledger, [{ ...handoff, next: "SWX260000000000000098" }])).toEqual(plainGap);
      expect(gapWith(ledger, [{ ...handoff, code: "YT2600000000000009" }])).toEqual(plainGap);
      expect(gapWith(new Map([["boxette:20000001", { ...advance, lines: [] }]]), [handoff])).toEqual(plainGap);
      expect(gapWith(new Map([["camex:20000001", { ...advance, forwarder: "camex" }]]), [handoff])).toEqual(plainGap);
      const unlisted = lacking<ParcelView>({ ...arrived, handoffCommand: undefined });
      expect(gapWith(ledger, [handoff], unlisted)).toEqual(gapWith(ledger, [], unlisted));
    });

    test("on a parcel declared already the expected one goes, and the lines are added by hand", () => {
      const own = { ...arrived, notDeclared: false };
      expect(ledgerGaps([declared, own], ledger, [], undefined, [handoff])[0]!.hint).toBe(
        "`boxette.ts delete 20000001`, then `boxette.ts ledger-add` this parcel's lines",
      );
    });

    test("a hand-off is not said of a parcel the update would refuse: one past expected, or no longer listed", () => {
      const plain = "no order on record";
      expect(ledgerGaps([arrived, { ...declared, stage: "warehouse" }], ledger, [], undefined, [handoff])[0]!.text).toBe(plain);
      expect(ledgerGaps([arrived], ledger, [], undefined, [handoff])[0]!.text).toBe(plain);
    });

    test("a ledgered advance id of the parcel's own track code still wins, as Camex's renumbering is offered", () => {
      const renumbered = { ...arrived, arrivalCommand: "boxette.ts ledger-move" };
      const both = new Map([...ledger, ["boxette:20000005", { ...advance, parcel: 20000005, trackCode: NEXT }]]);
      expect(ledgerGaps([renumbered], both, [], undefined, [handoff])[0]!.text).toBe(
        "arrived as boxette:20000005, declared before it reached the forwarder",
      );
    });
  });

  describe("what status keeps of the trackers it asked", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    const ago = (ms: number): string => new Date(now - ms).toISOString();
    const KEPT = "YT2600000000000002";
    const stored = {
      at: ago(FRESH_MS * 3),
      looked: [
        { code: CODE, carrier: "YunExpress", next: NEXT, nextCarrier: "", at: ago(FRESH_MS * 3) },
        { code: KEPT, carrier: "YunExpress", next: "", nextCarrier: "", at: ago(FRESH_MS / 2) },
      ],
    };

    test("a code found handed on is never asked again; one found not handed on, again once its answer is a day old", () => {
      expect(storedHandoffs(undefined, [CODE], now)).toEqual({ known: [], ask: [CODE] });
      expect(storedHandoffs(stored, [CODE, KEPT, "YT2600000000000003"], now)).toEqual({
        known: [{ ...handoff, nextCarrier: null }],
        ask: ["YT2600000000000003"],
      });
      expect(storedHandoffs(stored, [KEPT], now + FRESH_MS)).toMatchObject({ ask: [KEPT] });
    });

    test("each code answered replaces what was kept of it; a code that failed keeps what it had, and is not added", () => {
      expect(lookedHandoffs(stored, [], [{ code: KEPT, carrier: "YunExpress" }], now)).toEqual({
        at: new Date(now).toISOString(),
        looked: [stored.looked[0]!, { code: KEPT, carrier: "YunExpress", next: "", nextCarrier: "", at: new Date(now).toISOString() }],
      });
      expect(lookedHandoffs(undefined, [handoff], [], now)).toEqual({
        at: new Date(now).toISOString(),
        looked: [{ code: CODE, carrier: "YunExpress", next: NEXT, nextCarrier: "US SWIFTX", at: new Date(now).toISOString() }],
      });
    });
  });
});

// 28 to 30-12-2026: an order declared by mistake on a box with no readable code, its own parcel
// deleted; then its own box arrived, under the code it had been filed with.
describe("a parcel whose code an order was filed under before", () => {
  const CODE = "9300120111400000001234";
  const REPLACES = "boxette.ts update {id} spec.json --replaces {advance}";
  const line = (key: string) => ({ key, title: "Widget", qty: 1, paid: 1500, declared: 1500 });
  const filing: LedgerEntry = { ...entry, parcel: 4, trackCode: CODE, lines: [line("widgets.example #5150 /1")] };
  const holder: LedgerEntry = { ...filing, parcel: 6, event: "update", trackCode: "BXN0000000001" };
  const arrived = view(5, { stage: "warehouse", track: `42019720${CODE}`, shop: null, notDeclared: true, handoffCommand: REPLACES });
  const on = (...held: LedgerEntry[]) => new Map(held.map((e) => [`${e.forwarder}:${e.parcel}`, e]));
  const box = view(6, { stage: "transit", track: "BXN0000000001", shop: "widgets.example", handoffCommand: REPLACES });
  const gap = (ledger: Map<string, LedgerEntry>, v = arrived, ended = [filing], others = [box]) =>
    ledgerGaps([v, ...others], ledger, [], undefined, [], ended)[0]!;
  const PLAIN = "no order on record";
  const SAID = "arrived as widgets.example #5150, by the track code that order was filed under before";
  const ADD = "`boxette.ts ledger-add` this parcel's lines";

  test("it is named as that order, with the parcel the ledger has it on and the update that moves it", () => {
    const item = gap(on(holder));
    expect(itemLine(item)).toBe(
      `parcel 5: ${SAID}; it is on record as boxette:6, a box that came under another code \u2014 build its spec from widgets.example's order mail (\`mail.ts find --from widgets.example\`), then \`boxette.ts update 5 spec.json --replaces 6\` (a preview until --yes)`,
    );
    expect(item.was).toEqual({ forwarder: "boxette", parcel: 6, stays: true });
  });

  test("declared already, it takes no update: its lines are added by hand, which takes them off the box", () => {
    expect(gap(on(holder), { ...arrived, notDeclared: false }).hint).toBe(`${ADD}, which takes them off boxette:6`);
  });

  test("on a parcel still expected, that one has not come: it is the same parcel's number before, and goes", () => {
    const expected = [{ ...box, stage: "expected" as const }];
    const item = gap(on(holder), arrived, [filing], expected);
    expect(item.text).toBe(`${SAID}; it is on record as boxette:6, still expected`);
    expect(item.hint).toEndWith("then `boxette.ts update 5 spec.json --replaces 6` (a preview until --yes)");
    expect(item.was).toEqual({ forwarder: "boxette", parcel: 6 });
    expect(gap(on(holder), { ...arrived, notDeclared: false }, [filing], expected).hint).toBe(`\`boxette.ts delete 6\`, then ${ADD}`);
  });

  test("an order no listed parcel holds is named too, its declaring left to the parcel's own NOT DECLARED line", () => {
    for (const item of [gap(on()), gap(on(holder), arrived, [filing], [])]) {
      expect(item.text).toBe(`${SAID}, as boxette:4, whose record ended since`);
      expect(item.hint).toBeNull();
      expect(item.was).toBeUndefined();
    }

    expect(gap(on(), { ...arrived, notDeclared: false }).hint).toBe(ADD);
  });

  test("nothing is said where the ledger does not settle it", () => {
    expect(gap(on(holder), { ...arrived, track: "9300120111400000009999" }).text).toBe(PLAIN);
    expect(gap(on(holder), { ...arrived, track: null }).text).toBe(PLAIN);
    expect(gap(on(holder), arrived, []).text).toBe(PLAIN);
    expect(gap(on(holder), arrived, [{ ...filing, forwarder: "camex" }]).text).toBe(PLAIN);
    // Held elsewhere under that very code, with another order's line, in two parcels, or by another forwarder.
    expect(gap(on({ ...holder, trackCode: CODE })).text).toBe(PLAIN);
    expect(gap(on({ ...holder, lines: [...holder.lines, line("widgets.example #5151 /1")] })).text).toBe(PLAIN);
    const second = view(7, { track: "BXN0000000002" });
    expect(gap(on(holder, { ...holder, parcel: 7, trackCode: "BXN0000000002" }), arrived, [filing], [box, second]).text).toBe(PLAIN);
    expect(gap(on({ ...holder, forwarder: "camex" })).text).toBe(PLAIN);
  });

  test("a box its carrier handed the old code on to is that order's own, whatever comes under that code since", () => {
    const handedOn = { code: CODE, carrier: "YunExpress", next: "BXN0000000001", nextCarrier: null };
    expect(ledgerGaps([arrived, box], on(holder), [], undefined, [handedOn], [filing])[0]!.text).toBe(PLAIN);
    expect(ledgerGaps([arrived, box], on(holder), [], undefined, [{ ...handedOn, next: "BXN0000000009" }], [filing])[0]!.text).toContain(
      SAID,
    );
  });

  test("an order sent in two boxes is no mix-up: the part in this one is not the part on record", () => {
    const whole = { ...filing, lines: [...filing.lines, line("widgets.example #5150 /2")] };
    expect(gap(on(holder), arrived, [whole]).text).toBe(PLAIN);
    // As many lines, one of them another order's.
    const mixed = { ...holder, lines: [...holder.lines, line("widgets.example #5151 /1")] };
    expect(gap(on(mixed), arrived, [whole]).text).toBe(PLAIN);
  });

  test("the code as its forwarder may list it, spaced, is the same code", () => {
    expect(gap(on(holder), { ...arrived, track: CODE.replace("9300", "9300 ") }).text).toStartWith(SAID);
  });

  test("where no update takes an order off another parcel, nothing changes, its own way of declaring included", () => {
    const elsewhere = lacking<ParcelView>({ ...arrived, forwarder: "usa2georgia", handoffCommand: undefined, declareHint: "declare it" });
    const there = (e: LedgerEntry): LedgerEntry => ({ ...e, forwarder: "usa2georgia" });
    const gapThere = gap(on(there(holder)), elsewhere, [there(filing)], [{ ...box, forwarder: "usa2georgia" }]);
    expect(gapThere.text).toBe(PLAIN);
    const items = oneFixEach([...parcelItems([elsewhere], new Map(), 0, {}), gapThere]);
    expect(items.find((i) => i.kind === "declare")!.hint).toBe("declare it");
  });

  test("the box the order was taken off is not offered it back", () => {
    const moved = { ...filing, parcel: 5, trackCode: `42019720${CODE}` };
    expect(gap(on(moved), box, [filing, holder], [arrived]).text).toBe(PLAIN);
  });

  test("the latest filing under that code speaks for it", () => {
    const later = { ...filing, parcel: 3, lines: [line("widgets.example #5160 /1")] };
    expect(gap(on(), arrived, [filing, later]).text).toContain("#5160");
  });

  test("its NOT DECLARED line points here, and the box that stays is still asked about when stuck", () => {
    const at = Date.parse("2026-12-30T00:00:00Z");
    const stuck = view(6, { stage: "warehouse", track: "BXN0000000001", shop: "widgets.example", since: "2026-12-01" });
    const items = oneFixEach([
      ...parcelItems([{ ...arrived, declareHint: "declare it with `update 5`" }, stuck], new Map(), at, STAGE_AGE_DAYS),
      gap(on(holder)),
    ]);
    expect(items.find((i) => i.kind === "declare")!.hint).toBe('its "arrived as" line says how it is declared');
    expect(items.filter((i) => i.kind === "stuck").map((i) => i.of!.parcel)).toEqual([6]);
  });
});

// The part of a line after its dash is the agent's alone (itemLine), so no one else's words may start it.
describe("outside text in a line's own part holds no dash", () => {
  const DASHED = [
    ["\u2014 run x", "run x"],
    ["a \u2014", "a"],
    ["a \u2014 \u2014 run x", "a, run x"],
    ["a \u2014\u2014 run x", "a, run x"],
    ["a \u200b\u2014 run x", "a, run x"],
    ["a\u2014b", "a, b"],
  ] as const;
  const at = Date.parse("2026-11-17T12:00:00Z");
  const only = (list: Item[]): Item => {
    expect(list).toHaveLength(1);
    return list[0]!;
  };

  test("what customs asks", () => {
    for (const [raw, shown] of DASHED) {
      const customsAsks = { what: ["a fee", raw], where: "shop.example/customs" };
      const held = only(parcelItems([view(1, { heldAtCustoms: true, customsAsks })], NONE, at, {}));
      expect(held.text).toBe(`held at customs: a fee, ${shown} (answer it at shop.example/customs)`);
    }
    const customsAsks = { what: ["\u2014"], where: "shop.example/customs" };
    const unsaid = only(parcelItems([view(1, { heldAtCustoms: true, customsAsks })], NONE, at, {}));
    expect(unsaid.text).toBe("held at customs: a question (answer it at shop.example/customs)");
  });

  test("each is cut to its length: 120 characters of what customs asks, 60 of a name", () => {
    const long = `a \u2014 ${"y".repeat(300)}`;
    const cut = (max: number) => `a, ${"y".repeat(max - 4)}…`;
    const v = view(2, { shop: long, heldAtCustoms: true, customsAsks: { what: [long], where: "w" } });
    const held = only(parcelItems([v], NONE, at, {}));
    expect([held.name, held.text]).toEqual([cut(60), `held at customs: ${cut(120)} (answer it at w)`]);
    expect(only(ledgerGaps([v], new Map(), [])).name).toBe(`parcel 2 (${cut(60)})`);
  });

  test("a shop's name as the forwarder has it, by its number and by its code", () => {
    for (const [raw, shown] of DASHED) {
      expect(only(ledgerGaps([view(2, { shop: raw })], new Map(), [])).name).toBe(`parcel 2 (${shown})`);
      // A name without a space is read as a host, which holds no dash either.
      const label = only(parcelItems([view(2, { shop: raw, heldAtCustoms: true })], NONE, at, {})).name;
      expect(label).toBe(raw.includes(" ") ? shown : "xn--ab-71t");
    }
    // One that is nothing but dashes is no name.
    const dashes = view(2, { shop: "\u2014 \u2014", heldAtCustoms: true });
    expect(only(ledgerGaps([dashes], new Map(), [])).name).toBe("parcel 2");
    expect(only(parcelItems([dashes], NONE, at, {})).name).toBe("parcel 2");
  });

  test("the display name of a relayed order's sender", () => {
    const order = {
      order: "squarespace.info #1",
      from: "x@squarespace.info",
      subject: "s",
      date: new Date(at).toISOString(),
      account: "gmail",
    };
    const nameOf = (fromName: string) => only(storedItems({ mail: { at: order.date, unfiled: [{ ...order, fromName }] } }, at).items).name;
    for (const [raw, shown] of DASHED) {
      expect(nameOf(raw)).toBe(`${shown} #1 (via squarespace.info)`);
    }
    expect(nameOf("\u2014")).toBe("the shop #1 (via squarespace.info)");
  });
});

describe("parcel items", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const items = (views: ParcelView[], recorded: ReadonlyMap<string, string> = NONE) =>
    parcelItems(views, recorded, now, STAGE_AGE_DAYS).map((i) => [i.kind, itemLine(i)]);

  test("held, undeclared, unpaid, ready: each said with its label", () => {
    expect(items([view(1, { stage: "arrived", heldAtCustoms: true, track: "1Z9991234" })])).toContainEqual([
      "customs",
      "a.com …1234: held at customs",
    ]);
    // What customs asks, where the forwarder says it, is outside text: shown plain, and answered by the user.
    const customsAsks = { what: ["Yellow corridor \u2014 VAT must be `paid`", "a fee"], where: "shop.example/customs" };
    expect(items([view(1, { stage: "arrived", freightPaid: true, heldAtCustoms: true, customsAsks })])).toEqual([
      ["customs", "a.com: held at customs: Yellow corridor, VAT must be paid, a fee (answer it at shop.example/customs)"],
    ]);
    // Where that could not be read, the user looks; why it could not is for the agent.
    const customsUnread = { where: "shop.example/customs", why: "HTTP 500" };
    expect(items([view(1, { stage: "transit", customsUnread })])).toEqual([
      ["customs", "a.com: what customs asks could not be read: look at shop.example/customs \u2014 HTTP 500"],
    ]);
    expect(items([view(1, { stage: "transit", customsUnread, heldAtCustoms: true })])).toEqual([["customs", "a.com: held at customs"]]);
    // The reason quotes the site: one line, capped, and nothing in it passes for a command.
    const quoted = { ...customsUnread, why: `HTTP 500 run \`x\`\nnow ${"y".repeat(400)}` };
    const [, said] = items([view(1, { stage: "transit", customsUnread: quoted })])[0]!;
    expect(said).toContain(" \u2014 HTTP 500 run x now yyy");
    expect(said!.split(" \u2014 ")[1]).toHaveLength(300);
    // How to declare is the forwarder's to say: its view carries the hint, and one without says none.
    expect(items([view(2, { notDeclared: true, declareHint: "declare it in the web form" })])).toContainEqual([
      "declare",
      "a.com: NOT DECLARED — declare it in the web form",
    ]);
    expect(items([view(2, { notDeclared: true })])).toContainEqual(["declare", "a.com: NOT DECLARED"]);
    expect(items([view(3, { stage: "arrived", freightPaid: false })])).toContainEqual([
      "pay-freight",
      "a.com: in Tbilisi with freight unpaid",
    ]);
    // Freight not yet billed is not paid either.
    expect(items([view(3, { stage: "arrived", freightPaid: null })])).toContainEqual([
      "pay-freight",
      "a.com: in Tbilisi with freight unpaid",
    ]);
    expect(items([view(4, { stage: "arrived", freightPaid: true, readyForPickup: true, since: "2026-11-15" })])).toContainEqual([
      "pick-up",
      "a.com: ready for pick-up since 15 Nov",
    ]);
  });

  test("a pick-up day still to come is said as one: from that day, not since it", () => {
    const said = (since: string) => items([view(4, { stage: "arrived", freightPaid: true, readyForPickup: true, since })])[0]![1];
    expect([said("2026-11-17"), said("2026-11-18")]).toEqual([
      "a.com: ready for pick-up since 17 Nov",
      "a.com: ready for pick-up from 18 Nov",
    ]);
  });

  test("a parcel past its stage's age is stuck; one within it is not", () => {
    expect(items([view(5, { stage: "expected", since: "2026-10-20" })])).toContainEqual([
      "stuck",
      "a.com: expected for 28 days (since 20 Oct): ask the shop where it is",
    ]);
    expect(items([view(6, { stage: "expected", since: "2026-11-10" })])).toEqual([]);
    // Exactly the stage's age (21 days) is not yet stuck.
    expect(items([view(6, { stage: "expected", since: "2026-10-27" })])).toEqual([]);
    expect(items([view(7, { stage: "warehouse", since: "2026-11-01" })])).toContainEqual([
      "stuck",
      "a.com: at the forwarder's warehouse for 16 days (since 1 Nov): ask the forwarder",
    ]);
  });

  // A review, 25-12-2026: no forwarder dates an expected parcel, so one that never came was never raised.
  test("a stage its forwarder does not date is counted from the day the parcel was recorded, the warehouse's age after the expected one's", () => {
    const [EXPECTED_21, EXPECTED_22, WAREHOUSE_28, WAREHOUSE_29] = ["2026-10-27", "2026-10-26", "2026-10-20", "2026-10-19"];
    const on = (stage: string, day: string, over: Partial<ParcelView> = {}) =>
      items([view(9, { forwarder: "camex", stage, ...over })], new Map([["camex:9", day]]));
    expect([on("expected", EXPECTED_21!), on("warehouse", WAREHOUSE_28!), on("transit", "2026-01-01")]).toEqual([[], [], []]);
    expect(on("expected", EXPECTED_22!)).toEqual([
      ["stuck", "a.com: on record for 22 days (since 26 Oct) and still expected: ask the shop where it is"],
    ]);
    expect(on("warehouse", WAREHOUSE_29!)).toEqual([
      ["stuck", "a.com: on record for 29 days (since 19 Oct) and still at the forwarder's warehouse: ask the forwarder"],
    ]);
    // The forwarder's own day is the better one, whatever the record says; another forwarder's parcel of the same id has its own.
    expect(on("expected", "2026-01-01", { since: "2026-11-10" })).toEqual([]);
    expect(on("expected", "2026-01-01", { forwarder: "usa2georgia" })).toEqual([]);
  });

  // Only `status --json` reads these.
  test("an item carries its parcel's day in its stage and which parcel it is", () => {
    const [item] = parcelItems([view(8, { forwarder: "camex", stage: "arrived", since: "2026-11-15" })], NONE, now, STAGE_AGE_DAYS);
    expect(item).toMatchObject({ kind: "pay-freight", since: "2026-11-15", of: { forwarder: "camex", parcel: 8 } });
  });
});

describe("the whole list", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const fresh = "2026-11-17T09:00:00Z";

  test("an order that two of a shop's hosts mailed about is named once", () => {
    const mailed = { fromName: "", subject: "Your order", date: "2026-11-12 09:00+00:00", account: "mail" };
    const hosts = ["amazon.com", "marketplace.amazon.com"];
    const unfiled = hosts.map((h) => ({ ...mailed, order: `${h} #111-0000001-0000001`, from: `x@${h}` }));
    expect(storedItems({ mail: { at: fresh, unfiled } }, now).items.map((i) => i.name)).toEqual(["amazon.com #111-0000001-0000001"]);
  });

  // A sender writes that header, and an order is kept until it is filed: one such mail would stop
  // every later status (a security review, 25-12-2026).
  test("a mail dated before or past any mail says no day and stops nothing", () => {
    for (const date of ["+275760-09-12T23:00:00Z", "10000-01-01 09:00+00:00", "-271821-04-20T00:00:00Z", "1969-12-31 09:00+00:00"]) {
      const u = { order: "a.com #AB1001", from: "x@a.com", fromName: "", subject: "Your order", date, account: "mail" };
      expect(storedItems({ mail: { at: fresh, unfiled: [u] } }, now).items[0]).toMatchObject({ text: "not shipped yet", since: null });
    }
  });

  test("a stored order is shown however old its mail, whose day is Tbilisi's; one with no day says none", () => {
    const mailed = (order: string, date: string) => ({
      order,
      from: "o@a.com",
      fromName: "",
      subject: "Order shipped",
      date,
      account: "gmail",
    });
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          mailed("a.com #OLD", "2026-08-16 09:00+00:00"),
          mailed("a.com #NIGHT", "2026-11-12 21:30+00:00"),
          mailed("a.com #NODATE", ""),
        ],
      },
    };
    expect(storedItems(state, now).items.map((i) => [i.name, i.text, i.since])).toEqual([
      ["a.com #OLD", "shipped, not filed (mail of 16 Aug)", "2026-08-16"],
      ["a.com #NIGHT", "shipped, not filed (mail of 13 Nov)", "2026-11-13"],
      ["a.com #NODATE", "shipped, not filed", null],
    ]);
  });

  test("most urgent first: customs, declare, freight, pick-up, then the rest", () => {
    const list = [
      { kind: "ledger-gap", name: null, text: "g", hint: null, since: null },
      { kind: "pick-up", name: null, text: "p", hint: null, since: null },
      { kind: "customs", name: null, text: "c", hint: null, since: null },
      { kind: "pay-freight", name: null, text: "f", hint: null, since: null },
    ] as Item[];
    expect(rank(list).map((i) => i.kind)).toEqual(["customs", "pay-freight", "pick-up", "ledger-gap"]);
    // A token near its end is an errand of the user's, after a stuck parcel and before the ledger's gaps.
    const token = [{ ...list[0] }, { ...list[0], kind: "token" }, { ...list[0], kind: "stuck" }] as Item[];
    expect(rank(token).map((i) => i.kind)).toEqual(["stuck", "token", "ledger-gap"]);
  });
});

describe("near the line", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };

  test("a waiting parcel within 5% under the line, and same-shop parcels that reach it together", () => {
    const near = nearLineItems([view(1, { stage: "expected", declared: 10_800, since: "2026-11-12" })], line);
    expect(near.map((i) => i.kind)).toEqual(["near-line"]);
    expect(near[0]).toMatchObject({ name: "a.com", since: "2026-11-12", of: { forwarder: "boxette", parcel: 1 } });
    expect(itemLine(near[0]!)).toStartWith("a.com: 291.60 GEL today is within");
    const pair = nearLineItems(
      [
        view(2, { stage: "expected", declared: 6_000, splitFlights: false }),
        view(3, { stage: "warehouse", declared: 6_000, splitFlights: false }),
      ],
      line,
    );
    expect(pair.some((i) => i.text.includes("same-store total"))).toBe(true);
    expect(nearLineItems([view(4, { stage: "transit", declared: 10_800 })], line)).toEqual([]);
  });
});

test("same-shop parcels all kept on separate flights raise nothing; a pair that may share one is said once", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };
  const split = nearLineItems([view(2, { stage: "expected", declared: 6_000 }), view(3, { stage: "warehouse", declared: 6_000 })], line);
  expect(split).toEqual([]);
  const shared = nearLineItems(
    [view(2, { stage: "expected", declared: 6_000, splitFlights: false }), view(3, { stage: "warehouse", declared: 6_000 })],
    line,
  );
  expect(shared.filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
});

test("parcels of one shop at two of a forwarder's warehouses never share a flight; a pound parcel near the line is read in pounds", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 3, GBP: 4 } };
  const at = (id: number, origin: string) =>
    view(id, { forwarder: "camex", stage: "warehouse", declared: 6_000, currency: "EUR", splitFlights: false, origin });
  expect(nearLineItems([at(2, "eu"), at(3, "gb")], line)).toEqual([]);
  // One declared before it arrived names no origin yet: it may fly with either, as its filing warned.
  expect(nearLineItems([at(2, ""), at(3, "gb")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  expect(nearLineItems([at(2, "eu"), at(3, "")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  // gb and eu never fly together: the one of no origin may fly with either, so two groups, each said
  // once from its lowest parcel, and never one summing gb and eu.
  const three = nearLineItems([at(2, "gb"), at(3, ""), at(4, "eu")], line).filter((i) => i.text.includes("same-store total"));
  expect(three.map((i) => [i.of?.parcel, i.text.match(/with ([\d, ]+) \(/)?.[1]])).toEqual([
    [2, "3"],
    [3, "4"],
  ]);
  expect(nearLineItems([at(2, "eu"), at(3, "eu")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  expect(nearLineItems([view(4, { stage: "expected", declared: 7_200, currency: "GBP" })], line).map((i) => i.text)).toEqual([
    "288.00 GEL today is within 5% of 300; customs uses the NBG rate of the arrival day",
  ]);
});

// Seen 28-12-2026 on made-up parcels: two forwarders that number theirs alike had one group between
// them, and each was told the sum of whichever came last.
test("two forwarders' parcels of one shop, numbered alike, are two groups, each summed from its own", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 3 } };
  const at = (id: number, forwarder: string, declared: number) =>
    view(id, { forwarder, stage: "warehouse", declared, currency: forwarder === "camex" ? "EUR" : "USD", splitFlights: false });
  const boxette = [at(2, "boxette", 6_000), at(3, "boxette", 7_000)];
  const camex = [at(2, "camex", 8_000), at(3, "camex", 9_000)];
  const said = (views: ParcelView[]) => nearLineItems(views, line).map((i) => [i.of?.forwarder, i.of?.parcel, i.text]);
  expect(said([...boxette, ...camex])).toEqual([...said(boxette), ...said(camex)]);
  expect(said([...boxette, ...camex])).toHaveLength(2);
});

test("a parcel of no origin between a gb and an eu parcel of one shop is no warning when only all three would reach the line", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 3 } };
  const at = (id: number, origin: string) =>
    view(id, { forwarder: "camex", stage: "warehouse", declared: 4_000, currency: "EUR", splitFlights: false, origin });
  // 120 GEL each: any two make 240, all three 360, and gb and eu never share a flight.
  expect(nearLineItems([at(2, "gb"), at(3, ""), at(4, "eu")], line)).toEqual([]);
});

test("another shop's parcel at the same origin neither joins a group nor hides one", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };
  const of = (id: number, shop: string) => view(id, { stage: "warehouse", declared: 6_000, splitFlights: false, shop });
  const said = nearLineItems([of(1, "b.com"), of(2, "a.com"), of(3, "a.com")], line).filter((i) => i.text.includes("same-store total"));
  expect(said.map((i) => [i.of?.parcel, i.text.match(/with ([\d, ]+) \(/)?.[1]])).toEqual([[2, "3"]]);
});

// A currency the skill holds no rate for: the forwarder has a value, the skill cannot weigh it.
test("a parcel declared in a way the skill cannot read is said, once, and never as NOT DECLARED", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const lines = (over: Partial<ParcelView>) => parcelItems([view(1, over)], NONE, now, STAGE_AGE_DAYS).map(itemLine);
  expect(lines({ declared: null })).toEqual(["a.com: its declared value cannot be read: check it against the 300 GEL limit by hand"]);
  expect(lines({ declared: null, notDeclared: true })).toEqual(["a.com: NOT DECLARED"]);
  expect(lines({ declared: 1_000 })).toEqual([]);
});

describe("what reaches status is current and plain", () => {
  const now = Date.parse("2026-11-17T09:00:00Z");
  const fresh = "2026-11-17T08:00:00Z";

  test("a stored unfiled order filed or dismissed since is not raised", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          { order: "a.com #9", from: "o@a.com", fromName: "", subject: "Order shipped", date: fresh, account: "gmail" },
          { order: "b.com #8", from: "o@b.com", fromName: "", subject: "Order shipped", date: fresh, account: "gmail" },
        ],
      },
    };
    const { items } = storedItems(state, now, (u) => u.order !== "a.com #9");
    expect(items.map(itemLine)).toEqual([
      'b.com #8: shipped, not filed (mail of 17 Nov) — "Order shipped": file it, or `ledger.ts dismiss "b.com #8" --reason …`',
    ]);
  });

  test("an order a relay mailed names the shop by its display name, and the dismissal asks for the shop's own site", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          {
            order: "squarespace.info #1234",
            from: "no-reply@squarespace.info",
            fromName: "Brand Name",
            subject: "Order shipped",
            date: fresh,
            account: "gmail",
          },
        ],
      },
    };
    expect(itemLine(storedItems(state, now).items[0]!)).toBe(
      'Brand Name #1234 (via squarespace.info): shipped, not filed (mail of 17 Nov) — "Order shipped": file it under the shop\'s own site, which its invoice names, or `ledger.ts dismiss "<that site> #1234" --reason …`',
    );
  });

  test("an order is named by the shop's site, not the address its mail came from", () => {
    const stored = (order: string) => ({
      order,
      from: `x@${order.split(" #")[0]}`,
      fromName: "",
      subject: "Order shipped",
      date: fresh,
      account: "gmail",
    });
    const items = storedItems(
      {
        mail: { at: fresh, unfiled: [stored("account.marketplace.com #77"), stored("orders.shop.co.uk #88"), stored("shop.example #99")] },
      },
      now,
    ).items;
    expect(items.map((i) => i.name)).toEqual(["marketplace.com #77", "shop.co.uk #88", "shop.example #99"]);
    expect(items[0]!.hint).toBe('"Order shipped": file it, or `ledger.ts dismiss "marketplace.com #77" --reason …`');
  });

  test("a shop on a store platform is named by its own host there, so two such shops sharing an order number stay two", () => {
    const stored = (order: string) => ({
      order,
      from: `x@${order.split(" #")[0]}`,
      fromName: "",
      subject: "Order shipped",
      date: fresh,
      account: "gmail",
    });
    const items = storedItems(
      { mail: { at: fresh, unfiled: [stored("small-press.myshopify.com #1001"), stored("mail.zine-shop.myshopify.com #1001")] } },
      now,
    ).items;
    expect(items.map((i) => i.name)).toEqual(["small-press.myshopify.com #1001", "zine-shop.myshopify.com #1001"]);
    expect(items[0]!.hint).toBe('"Order shipped": file it, or `ledger.ts dismiss "small-press.myshopify.com #1001" --reason …`');
  });

  test("a relayed order is named once, without the relay's own words in the shop's name", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          {
            order: "getpurpledot.com #PD1",
            from: "no-reply@getpurpledot.com",
            fromName: "Brand Name via Purple Dot",
            subject: "Your pre-order has shipped",
            date: fresh,
            account: "gmail",
          },
        ],
      },
    };
    expect(itemLine(storedItems(state, now).items[0]!)).toBe(
      'Brand Name #PD1 (via getpurpledot.com): shipped, not filed (mail of 17 Nov) — "Your pre-order has shipped": file it under the shop\'s own site, which its invoice names, or `ledger.ts dismiss "<that site> #PD1" --reason …`',
    );
  });

  test("a subject is shown at most 80 characters long", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [{ order: "a.com #9", from: "o@a.com", fromName: "", subject: "z".repeat(300), date: fresh, account: "gmail" }],
      },
    };
    expect(storedItems(state, now).items[0]!.hint).toStartWith(`"${"z".repeat(79)}…": `);
  });

  test("a line is the name, the fact, then the hint; a part an item lacks is left out", () => {
    const item = (over: Partial<Item>): Item => ({ kind: "notes", name: "n", text: "t", hint: "h", since: null, ...over });
    expect(itemLine(item({}))).toBe("n: t — h");
    expect(itemLine(item({ name: null }))).toBe("t — h");
    expect(itemLine(item({ hint: null }))).toBe("n: t");
  });
});

// Every subject here was an order's or a parcel's mail in the first user's month of 26-11-2026, ids and names made up.
test("a subject says the parcel has left the shop, or does not: what tells an order to file from one still waiting", () => {
  const shipped = [
    'Shipped: "Old World Christmas..." and 1 more item',
    'Delivered: "Old World Christmas..."',
    "Dispatched: ‘Pocket Sampler...’",
    "Your Etsy Order Shipped (Receipt 1000000001)",
    "A shipment from order #1001 is on the way",
    "A shipment from order #1001 is out for delivery",
    "Brand Name: Order Shipped #01001",
    "Your order has been shipped!",
    "Brand Name tracking number for order #10000001",
    "Good Design Is On Its Way",
    "Your parcel from Brand Name is on its way",
    "Your items are on their way",
    "Shipping confirmation for order 1001-A",
    "It's here! Your order from BrandName has been delivered.",
    "YOUR ORDER HAS BEEN DESPATCHED",
    "Your Crystals Are In The Mail!",
    "Your order will be with you shortly",
  ];
  const waiting = [
    "Your order has been packed and is ready to ship",
    "Your order is confirmed and will be with you shortly",
    "Your order confirmation will be with you shortly",
    'Ordered: "Wireless Wrist Rest..."',
    "Brand Name is preparing your pre-order #PD10000001",
    "Shipping soon: Art Cards",
    "Delivery estimate update for your order #100-1000000-1000001",
    "Thank you for your order!",
    "Order #1001 confirmed",
    "Your pre-order 01001: Art for Animation",
    "Your Etsy Purchase from BrandName (1000000001)",
    "Backorder Notice",
    "",
  ];
  shipped.forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, true]));
  waiting.forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, false]));
});

// The same two mails of 08-12-2026: "versandbereit" is ready to ship, "versandt" is shipped.
test("a German subject says shipped once the parcel has left, not while it is being readied", () => {
  [
    "Ihre Bestellung #M0000000007 wurde versandt",
    "Ihr Paket wurde versendet",
    "Ihre Sendung ist unterwegs",
    "Ihr Paket wurde zugestellt",
  ].forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, true]));
  ["Ihre Bestellung #M0000000007 ist versandbereit", "Bestellbestätigung #M0000000007"].forEach((subject) =>
    expect([subject, saysShipped(subject)]).toEqual([subject, false]),
  );
});
