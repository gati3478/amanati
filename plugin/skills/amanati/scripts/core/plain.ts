// plain.ts — text from outside (a mail, an add-on's source, a forwarder's free text) made safe to show in a
// command's output that Claude reads: it can neither break a line nor pass for a quoted command.

// Control characters, quotes, backticks and backslashes; and the same but quotes.
const UNSAFE = /[`"'\\\u0000-\u001f\u007f-\u009f]+/g;
const UNSAFE_IN_PROSE = /[`\\\u0000-\u001f\u007f-\u009f]+/g;

// Invisible format characters, dropped: a bidi override reorders what is read after it. The
// zero-width joiner stays, since it only joins an emoji.
const INVISIBLE = /(?!\u200d)\p{Cf}/gu;

const capped = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// Outside text shown inside our own message: a subject, a shop name.
export const plain = (text: string, max: number): string => capped(text.replace(INVISIBLE, "").replace(UNSAFE, " "), max);

// A message that quotes outside text, an add-on's note: one line, its quotes kept for reading, nothing
// that could pass for a command.
export const prose = (text: string, max: number): string => capped(text.replace(INVISIBLE, "").replace(UNSAFE_IN_PROSE, " "), max);
