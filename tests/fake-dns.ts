// A stand-in DNS server on loopback that answers MX questions from a table, so no test asks the
// real DNS: each domain's records as [preference, host], an empty host being a null MX (RFC 7505);
// any other domain does not exist. Its socket does not keep a test run alive.

type Records = Readonly<Record<string, readonly (readonly [number, string])[]>>;

const MX_TYPE = 15;
const IN_CLASS = 1;
const TTL_SECONDS = 60;
// A response, recursion desired and available: no error, or the name does not exist.
const ANSWERED = [0x81, 0x80];
const NO_SUCH_NAME = [0x81, 0x83];
// The question's name, at the message's 12th byte, pointed to from each answer.
const QUESTION_NAME = [0xc0, 0x0c];

const encoded = (host: string): number[] => [
  ...host
    .split(".")
    .filter(Boolean)
    .flatMap((label) => [label.length, ...new TextEncoder().encode(label)]),
  0,
];
const u16 = (n: number): number[] => [n >> 8, n & 0xff];
const u32 = (n: number): number[] => [...u16(n >>> 16), ...u16(n & 0xffff)];

function answer(query: Uint8Array, records: Records): Uint8Array {
  const labels: string[] = [];
  let at = 12;
  while (query[at]) {
    labels.push(new TextDecoder().decode(query.subarray(at + 1, at + 1 + query[at]!)));
    at += query[at]! + 1;
  }

  const question = query.subarray(12, at + 5);
  const found = records[labels.join(".").toLowerCase()];
  const answers = (found ?? []).flatMap(([preference, host]) => {
    const data = [...u16(preference), ...encoded(host)];
    return [...QUESTION_NAME, ...u16(MX_TYPE), ...u16(IN_CLASS), ...u32(TTL_SECONDS), ...u16(data.length), ...data];
  });
  const head = [query[0]!, query[1]!, ...(found ? ANSWERED : NO_SUCH_NAME), ...u16(1), ...u16(found?.length ?? 0), ...u16(0), ...u16(0)];
  return new Uint8Array([...head, ...question, ...answers]);
}

// The server's address, as the resolver takes it: "127.0.0.1:<port>".
export async function startFakeDns(records: Records): Promise<string> {
  const socket = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: {
      data: (s, query, port, address) => {
        s.send(answer(new Uint8Array(query), records), port, address);
      },
    },
  });
  socket.unref();
  return `127.0.0.1:${socket.port}`;
}
