// A preload that stops a script's clock at the instant in FAKE_NOW, for a test of what a script
// decides by the day: put BUN_OPTIONS="--preload <this file>" and FAKE_NOW in the script's env.
// `Date.now()` and `new Date()` with no argument read the stopped clock; every other use of Date
// is the real one.

const stopped = Date.parse(process.env.FAKE_NOW ?? "");
if (Number.isNaN(stopped)) {
  throw new Error("fake-clock.ts: FAKE_NOW holds no instant");
}

globalThis.Date = new Proxy(Date, {
  construct: (real, args, target) => Reflect.construct(real, args.length ? args : [stopped], target),
  apply: (real) => new real(stopped).toString(),
  get: (real, key, receiver) => (key === "now" ? () => stopped : Reflect.get(real, key, receiver)),
});
