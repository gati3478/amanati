// compat-shapes.ts — the shape of a profile and of a ledger with every value left out: field names
// in the order written, value types, a date's layout. A fixture covers a user's real file when the
// real file has no shape the fixture lacks; tests/live/compat-shapes.ts counts that, and
// compat.test.ts holds the fixtures to the shapes counted on 10-12-2026.

type Row = Record<string, unknown>;
type Shapes = Map<string, number>;

const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

function typeOf(v: unknown): string {
  if (v === null) {
    return "null";
  }

  if (Array.isArray(v)) {
    return `[${[...new Set(v.map(typeOf))].join("|")}]`;
  }

  if (typeof v === "number") {
    return Number.isInteger(v) ? "int" : "float";
  }

  return isRow(v) ? "{}" : typeof v;
}

const fields = (row: Row, skip: string[] = []): string =>
  Object.keys(row)
    .map((k) => (skip.includes(k) ? k : `${k}:${typeOf(row[k])}`))
    .join(" ");

const count = (shapes: Shapes, shape: string): void => void shapes.set(shape, (shapes.get(shape) ?? 0) + 1);

// A forwarder without a script is the user's own word for it: its id is a value, not a field name.
const OTHER_FORWARDER = "<other>";
const masked = (id: unknown, scripted: ReadonlySet<string>): string => (typeof id === "string" && scripted.has(id) ? id : OTHER_FORWARDER);

const DIGIT = /\d/g;
const LINE_KEY = /^\S+ #\S+ \/\d+$/; // "shop.example #1000000 /1"
const ORDER_KEY = /^\S+ #\S+$/;
const NON_ASCII = /[^\x20-\x7e]/;
const DISMISSED = "not-filed";
const DISMISSED_BY = ["order", "shop", "parcel"];

const bucket = (n: number): string => (n === 0 ? "0" : n === 1 ? "1" : "2+");
const form = (key: unknown, pattern: RegExp): string =>
  typeof key === "string" && pattern.test(key) ? "as written by the scripts" : "another form";

// Each ledger line as "entry …", each order line of an entry as "line …", and what a reader
// branches on as "has …": a currency, a parcel with no lines, lines that do not add up.
export function ledgerShapes(text: string, scripted: ReadonlySet<string>): Shapes {
  const shapes: Shapes = new Map();

  for (const written of text.split("\n")) {
    if (!written.trim()) {
      continue;
    }

    const row = JSON.parse(written) as Row;
    const event = String(row.event);
    const at = String(row.at).replace(DIGIT, "9");
    const whose = "forwarder" in row ? ` | ${masked(row.forwarder, scripted)}` : "";
    count(shapes, `entry ${event} | ${fields(row, ["lines"])} | at ${at}${whose}`);

    if (event === DISMISSED) {
      count(shapes, `has a dismissal by ${DISMISSED_BY.find((k) => k in row) ?? "nothing known"}`);
      if ("order" in row) {
        count(shapes, `has a dismissed order ${form(row.order, ORDER_KEY)}`);
      }

      continue;
    }

    count(shapes, `has currency ${String(row.currency)}`);
    const lines = Array.isArray(row.lines) ? (row.lines as Row[]) : [];
    count(shapes, `has ${bucket(lines.length)} lines on a ${event}`);

    if (lines.length && lines.every((l) => typeof l.declared === "number")) {
      const sum = lines.reduce((s, l) => s + (l.declared as number), 0);
      count(shapes, `has lines adding up ${sum === row.declared ? "to" : "to other than"} the declared total on a ${event}`);
    }

    for (const line of lines) {
      count(shapes, `line of a ${event} | ${fields(line)}`);
      count(shapes, `has a line key ${form(line.key, LINE_KEY)}`);
      if (typeof line.qty === "number" && line.qty > 1) {
        count(shapes, "has a quantity above one");
      }

      if (typeof line.title === "string" && NON_ASCII.test(line.title)) {
        count(shapes, "has a title beyond ASCII");
      }
    }
  }

  return shapes;
}

const MAILBOXES = "mailboxes";
const FORWARDERS = "forwarders";

// Each key of the profile by its path and type; a mailbox by the keys it carries, whichever it is.
export function profileShapes(text: string, scripted: ReadonlySet<string>): Shapes {
  const shapes: Shapes = new Map();

  const walk = (table: Row, at: string): void => {
    for (const [key, value] of Object.entries(table)) {
      const path = [at, at === FORWARDERS ? masked(key, scripted) : key].filter(Boolean).join(".");

      if (path === MAILBOXES && Array.isArray(value)) {
        value.filter(isRow).forEach((m) => count(shapes, `${MAILBOXES}[] | ${fields(m)}`));
      } else if (isRow(value)) {
        walk(value, path);
      } else {
        count(shapes, `${path}: ${typeOf(value)}`);
      }
    }
  };

  const profile = Bun.TOML.parse(text) as Row;
  walk(profile, "");

  const secrets = isRow(profile.secrets) ? profile.secrets : {};
  count(shapes, `has manager ${String(secrets.manager)}`);
  if (Array.isArray(secrets.token_command)) {
    count(shapes, `has a token printed by ${String(secrets.token_command[0])}`);
  }

  return shapes;
}

// The shapes of `real` that no fixture has.
export function uncovered(real: Shapes, fixtures: Shapes[]): string[] {
  return [...real.keys()].filter((shape) => !fixtures.some((f) => f.has(shape))).sort();
}
