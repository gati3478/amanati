import { describe, expect, test } from "bun:test";
import { forwarderOf, shipToRefusal, type ForwarderProfile } from "../plugin/skills/amanati/scripts/forwarders/forwarder.ts";

// Two forwarders with warehouses in the same city: only the room code tells them apart.
const PROFILES: [ForwarderProfile, ...ForwarderProfile[]] = [
  { id: "northbox", name: "northbox", roomCodes: ["QX4521"] },
  { id: "seaparcel", name: "seaparcel", roomCodes: ["SP-778", "SP-779"] },
];

const address = (line2: string): string[] => ["Alex Example", "100 Test Street", line2, "SPRINGFIELD, OR 97477", "United States"];

describe("forwarderOf", () => {
  test("the room code on any line names the forwarder, whatever its case", () => {
    expect(forwarderOf(address("Suite QX4521"), PROFILES)).toBe("northbox");
    expect(forwarderOf(address("#qx4521,"), PROFILES)).toBe("northbox");
    expect(forwarderOf(["Alex Example QX4521", "100 Test Street", "SPRINGFIELD, OR 97477"], PROFILES)).toBe("northbox");
  });

  test("an address with no room code belongs to no forwarder", () => {
    expect(forwarderOf(address("Apt 4"), PROFILES)).toBeNull();
    expect(forwarderOf([], PROFILES)).toBeNull();
  });

  test("a code inside a longer token is not a match", () => {
    expect(forwarderOf(address("Suite QX45210"), PROFILES)).toBeNull();
    expect(forwarderOf(address("Suite AQX4521"), PROFILES)).toBeNull();
    expect(forwarderOf(address("Suite SP-7781"), PROFILES)).toBeNull();
  });

  test("two forwarders in one city are told apart by the code", () => {
    expect(forwarderOf(address("Suite QX4521"), PROFILES)).toBe("northbox");
    expect(forwarderOf(address("Unit SP-778"), PROFILES)).toBe("seaparcel");
  });

  test("a profile without a room code matches nothing", () => {
    expect(forwarderOf(address("Suite QX4521"), [{ id: "blank", name: "blank", roomCodes: [" "] }])).toBeNull();
  });
});

describe("shipToRefusal, the address gate", () => {
  const [own, ...others] = PROFILES;

  test("an order shipped to our own room code passes", () => {
    expect(shipToRefusal(address("Suite QX4521"), own, others)).toBeNull();
  });

  test("an order shipped to another forwarder is refused, naming it", () => {
    expect(shipToRefusal(address("Unit SP-778"), own, others)).toBe("ships to seaparcel's warehouse, not northbox's");
  });

  test("an order shipped to a home address is refused, quoting the address", () => {
    expect(shipToRefusal(["Alex Example", "Rua Exemplo 1", "Lisboa", "Portugal"], own, others)).toBe(
      "ships to an address with no forwarder's room code: Alex Example, Rua Exemplo 1, Lisboa, Portugal",
    );
  });

  test("a blank own room code lets nothing through", () => {
    expect(shipToRefusal(address("Suite QX4521"), { id: "northbox", name: "northbox", roomCodes: [""] }, [])).not.toBeNull();
  });
});

describe("several codes", () => {
  test("any of a forwarder's room codes matches", () => {
    expect(forwarderOf(address("Unit SP-779"), PROFILES)).toBe("seaparcel");
  });
});
