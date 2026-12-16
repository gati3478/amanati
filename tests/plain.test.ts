import { expect, test } from "bun:test";
import { plain, prose } from "../plugin/skills/amanati/scripts/core/plain.ts";

test("plain drops quotes too; prose keeps quotes, drops backticks, backslashes and control characters", () => {
  expect(plain('a "b" `c`\n', 80)).toBe("a b c");
  expect(prose('row "Mug" `rm`\\\n\u0007x', 80)).toBe('row "Mug" rm x');
  expect(prose("x".repeat(20), 10)).toBe(`${"x".repeat(9)}…`);
});

// Amazon's subjects wrap the order id in U+200E; a U+202E would reorder what is read after it.
test("invisible format characters are dropped and C1 controls are spaced; an emoji's joiner stays", () => {
  expect(prose("order ‎#113-1‎", 80)).toBe("order #113-1");
  expect(plain("evil‮txt.exe⁦x⁩", 80)).toBe("eviltxt.exex");
  expect(prose("a​b­c﻿d⁠e", 80)).toBe("abcde");
  expect(prose("a\u0085b\u009bc", 80)).toBe("a b c");
  expect(prose("👨‍👩", 80)).toBe("👨‍👩");
});
