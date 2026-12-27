// The profile as setup writes it: tables as text, appended, and one key set in place.

import { describe, expect, test } from "bun:test";
import { addToTable, append, removeTable, setKey, setSecret, table } from "../plugin/skills/amanati/scripts/core/profile-text.ts";

describe("table", () => {
  test("each value in TOML's form, a key with no value left out", () => {
    expect(
      table("[forwarders.x]", {
        name: 'A "quoted" \\ name',
        count: 3,
        on: true,
        off: false,
        list: ["a", "b"],
        numbers: [1, 2],
        none: [],
        cert: null,
        later: undefined,
      }),
    ).toBe(
      '[forwarders.x]\nname = "A \\"quoted\\" \\\\ name"\ncount = 3\non = true\noff = false\nlist = ["a", "b"]\nnumbers = [1, 2]\nnone = []\n',
    );
  });

  test("what it writes reads back as it was given", () => {
    const values = { title: 'Mail "main" box / one', line: "two\nlines\ttabbed", list: ["[Gmail]/All Mail", "ქართული"] };
    expect(Bun.TOML.parse(table("[t]", values))).toEqual({ t: values });
  });
});

describe("append", () => {
  test("under what is there, a blank line between, whatever the file ended with", () => {
    expect(append("", "[a]\nk = 1\n")).toBe("[a]\nk = 1\n");
    expect(append("# only a comment\n[a]\nk = 1", "[b]\n")).toBe("# only a comment\n[a]\nk = 1\n\n[b]\n");
    expect(append("[a]\nk = 1\n\n\n", "[b]\n")).toBe("[a]\nk = 1\n\n[b]\n");
  });
});

describe("setSecret", () => {
  const PROFILE =
    '# mine\n[secrets]\nmanager = "proton-pass"\n# a comment on the token\ntoken_command = ["print-token"]\n\n# the dashboard\n[dashboard]\nurl = "x"\n';

  test("a new key goes after the table's last key, and nothing else moves", () => {
    expect(setSecret(PROFILE, "token_expires", "2027-11-25")).toBe(
      '# mine\n[secrets]\nmanager = "proton-pass"\n# a comment on the token\ntoken_command = ["print-token"]\ntoken_expires = "2027-11-25"\n\n# the dashboard\n[dashboard]\nurl = "x"\n',
    );
  });

  test("a key that is there is replaced where it stands, and only under [secrets]", () => {
    const other = `${PROFILE}\n[ledger]\ntoken_expires = "elsewhere"\n`;
    const once = setSecret(other, "token_expires", "2027-11-25");
    expect(setSecret(once, "token_expires", "2028-01-02")).toBe(
      once.replace('token_expires = "2027-11-25"', 'token_expires = "2028-01-02"'),
    );
    expect(once).toContain('[ledger]\ntoken_expires = "elsewhere"');
  });

  test("a table with no key yet, and a table that ends the file", () => {
    expect(setSecret("[secrets]\n[dashboard]\n", "manager", "1password")).toBe('[secrets]\nmanager = "1password"\n[dashboard]\n');
    expect(setSecret('[secrets]\nmanager = "proton-pass"', "token_command", ["a", "b"])).toBe(
      '[secrets]\nmanager = "proton-pass"\ntoken_command = ["a", "b"]',
    );
  });

  test("a profile with no [secrets] is refused", () => {
    expect(() => setSecret("[dashboard]\n", "manager", "x")).toThrow("[secrets] is written another way in the profile: edit it there");
  });
});

describe("setKey, beside what a hand wrote", () => {
  test("the comment that ends the line stays, and a # inside a string is none", () => {
    const TABLE = '[declare]\nshipping = false # asked the accountant\nnote = "a # b"  # mine # too\nplain = "c # d"\n';
    expect(setKey(TABLE, "[declare]", "shipping", true)).toBe(TABLE.replace("false", "true"));
    expect(setKey(TABLE, "[declare]", "note", "x")).toBe(TABLE.replace('"a # b"', '"x"'));
    expect(setKey(TABLE, "[declare]", "plain", "x")).toBe(TABLE.replace('"c # d"', '"x"'));
  });

  test("a new key goes under a list written over several lines, never into it", () => {
    const LAST = '[[mailboxes]]\nname = "one"\nsearch = [\n  "INBOX",\n  "All", # both\n]\n\n# the next\n[amazon]\nlogin = "x"\n';
    const edited = setKey(LAST, "[[mailboxes]]", "archive", "Archive", 'name = "one"');
    expect(edited).toBe(LAST.replace("]\n\n# the next", ']\narchive = "Archive"\n\n# the next'));
  });

  test("a table is told among lines of Windows' ends and its own", () => {
    const MIXED = '[declare] # mine\r\nshipping = false\r\n\r\n[amazon]\nlogin = "x"\n';
    const edited = Bun.TOML.parse(setKey(MIXED, "[declare]", "gift_cards", true)) as Record<string, unknown>;
    expect(edited.declare).toEqual({ shipping: false, gift_cards: true });
    expect(setKey(MIXED, "[declare]", "shipping", true)).toBe(MIXED.replace("false", "true"));
    expect(setKey(MIXED, "[declare]", "shipping", null)).toBe(MIXED.replace("shipping = false\r\n", ""));
  });
});

describe("setKey, a dotted key", () => {
  const TABLE = '[forwarders.camex]\nname = "Camex"\n\n[dashboard]\nurl = "x"\n';

  test("goes after the table's last key, a dotted one included, and is replaced where it stands", () => {
    const one = setKey(TABLE, "[forwarders.camex]", "lane.gb", "A");
    expect(one).toBe('[forwarders.camex]\nname = "Camex"\nlane.gb = "A"\n\n[dashboard]\nurl = "x"\n');
    const two = setKey(one, "[forwarders.camex]", "lane.eu", "B");
    expect(two).toBe('[forwarders.camex]\nname = "Camex"\nlane.gb = "A"\nlane.eu = "B"\n\n[dashboard]\nurl = "x"\n');
    expect(setKey(two, "[forwarders.camex]", "lane.gb", "C")).toBe(two.replace('"A"', '"C"'));
  });

  test("its dot is a dot: a key that differs there is another key", () => {
    const text = '[forwarders.camex]\nlane-gb = "A"\n';
    expect(setKey(text, "[forwarders.camex]", "lane.gb", "B")).toBe('[forwarders.camex]\nlane-gb = "A"\nlane.gb = "B"\n');
  });
});

describe("setKey, in one of several tables under one header", () => {
  const BOXES =
    '[[mailboxes]]\nname = "first"\nsearch = ["INBOX"]\n\n# the second\n[[mailboxes]]\nname = "second"\nsearch = ["INBOX"]\narchive = "Old"\n\n[browser]\nport = 9222\n';
  const SECOND = 'name = "second"';

  test("the table holding its own line takes the key, after its last one; every other byte stays", () => {
    expect(setKey(BOXES, "[[mailboxes]]", "archive", "Archive", 'name = "first"')).toBe(
      BOXES.replace('name = "first"\nsearch = ["INBOX"]\n', 'name = "first"\nsearch = ["INBOX"]\narchive = "Archive"\n'),
    );
    expect(setKey(BOXES, "[[mailboxes]]", "archive", "New", SECOND)).toBe(BOXES.replace('"Old"', '"New"'));
  });

  test("no value takes the key's line out, and a table that never had it is left as it is", () => {
    expect(setKey(BOXES, "[[mailboxes]]", "archive", null, SECOND)).toBe(BOXES.replace('archive = "Old"\n', ""));
    expect(setKey(BOXES, "[[mailboxes]]", "archive", null, 'name = "first"')).toBe(BOXES);
  });

  test("a header and a line of its own are told however a hand wrote them: a comment after, no spaces, other quotes", () => {
    const own = BOXES.replace(`# the second\n[[mailboxes]]\n${SECOND}`, "# the second\n[[mailboxes]]  # work\nname='second' # mine");
    expect(setKey(own, "[[mailboxes]]", "archive", "New", SECOND)).toBe(own.replace('"Old"', '"New"'));
    expect(removeTable(own, "[[mailboxes]]", SECOND)).toBe(removeTable(BOXES, "[[mailboxes]]", SECOND));
    expect(setKey("[declare] # counted\nshipping = true\n", "[declare]", "shipping", false)).toBe(
      "[declare] # counted\nshipping = false\n",
    );
    // Past a value written over several lines, none of them a line of TOML by itself.
    const long = own.replace("name='second' # mine\nsearch = [\"INBOX\"]", "search = [\n  \"INBOX\",\n]\nname='second' # mine");
    expect(long).not.toBe(own);
    expect(setKey(long, "[[mailboxes]]", "archive", "New", SECOND)).toBe(long.replace('"Old"', '"New"'));
  });

  test("a table none of them is, by its own line, is an error: nothing is added under a header that takes several", () => {
    expect(() => setKey(BOXES, "[[mailboxes]]", "archive", "x", 'name = "third"')).toThrow(
      '[[mailboxes]] with name = "third" is written another way in the profile: edit it there',
    );
  });
});

// An add-on's answers: its table whole where the profile has none, else the keys it lacks of the one
// it has. What the user wrote is never overwritten: `set` writes no add-on's table.
describe("addToTable", () => {
  const HAS = '[secrets]\nmanager = "proton-pass"\n\n[notes]\nfolder = "F"\n# a note of the user\ncount = 11\n\n[browser]\ncdp_url = "x"\n';

  test("a table the profile lacks is added whole, under what is there", () => {
    expect(addToTable('[secrets]\nmanager = "proton-pass"\n', "[notes]", { folder: "F", count: 11 })).toBe(
      '[secrets]\nmanager = "proton-pass"\n\n[notes]\nfolder = "F"\ncount = 11\n',
    );
  });

  test("into the one it has, each key after its last key; every other byte stays", () => {
    expect(addToTable(HAS, "[notes]", { url: "https://e", login: "V/Notes" })).toBe(
      HAS.replace("count = 11\n", 'count = 11\nurl = "https://e"\nlogin = "V/Notes"\n'),
    );
  });

  test("a key the table holds is refused by name, and nothing is added", () => {
    expect(() => addToTable(HAS, "[notes]", { url: "https://e", count: 12 })).toThrow(
      "[notes] holds count already: edit it in the profile, which setup does not overwrite",
    );
  });
});
