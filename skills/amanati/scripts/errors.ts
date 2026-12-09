// errors.ts — the base of every expected failure: runMain prints its message as one line and exits
// with its code; any other error is a bug and keeps its stack.

const EXIT_FAILED = 1;

export class ParcelError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = EXIT_FAILED,
  ) {
    super(message);
  }
}

// A filing the rules refuse: "not filed", with the reason.
export class Refusal extends ParcelError {}

// A spec that cannot be filed as written: a typo, a figure that does not add up.
export class SpecError extends ParcelError {}

// A write that Boxette may or may not have applied: a 5xx, a dropped connection, no answer in
// time. `answer` says what came back ("HTTP 502", "no answer within 30 s"); never retry blind.
export class AmbiguousWrite extends ParcelError {
  constructor(
    readonly answer: string,
    detail: string,
  ) {
    super(`${answer}: ${detail}`);
  }
}

// The address gate's refusal: the order ships somewhere this forwarder does not serve. `reason`
// is the short record of it ("ships to USA2Georgia"), without the address.
// `forwarder`: the forwarder the order ships to, when its address names one; null when it names none.
export class NotFiled extends Refusal {
  constructor(
    message: string,
    readonly reason: string,
    readonly forwarder: string | null,
  ) {
    super(message);
  }
}
