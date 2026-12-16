// forwarder.ts — which forwarder a shop's ship-to address belongs to. A forwarder gives every
// customer the same warehouse address plus a room code on line 2, so the room code is what tells
// two forwarders in one city apart. Pure; neutral to both the shop and the forwarder.

// A forwarder as the profile names it: its table id, its display name, the room codes it gives
// this user (one per origin warehouse, possibly).
export type ForwarderProfile = { id: string; name: string; roomCodes: string[] };

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The room code must stand alone: "QX4521" is found in "Suite QX4521" and "#qx4521,", not in
// "QX45210".
export function forwarderOf(shipToLines: string[], profiles: ForwarderProfile[]): string | null {
  for (const p of profiles) {
    for (const raw of p.roomCodes) {
      const code = raw.trim();
      if (!code) {
        continue;
      }

      const alone = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(code)}(?![\\p{L}\\p{N}])`, "iu");
      if (shipToLines.some((line) => alone.test(line))) {
        return p.name;
      }
    }
  }

  return null;
}

// The address gate: null when the order ships to `own`'s warehouse, else why it is not filed with
// `own`. `others` only name where it went instead.
export function shipToRefusal(shipToLines: string[], own: ForwarderProfile, others: ForwarderProfile[]): string | null {
  if (forwarderOf(shipToLines, [own])) {
    return null;
  }

  const other = forwarderOf(shipToLines, others);

  return other
    ? `ships to ${other}'s warehouse, not ${own.name}'s`
    : `ships to an address with no forwarder's room code: ${shipToLines.join(", ")}`;
}
