// A program's output as a row draws it: one line as a terminal would leave
// it, and the last line with text, which the band's tree draws after a
// background shell's or Monitor's name (band_tree.ts).  Pure.

/** The columns between tab stops. */
const TAB = 8;

const CSI_BODY = /^\[[0-?]*[ -/]*[@-~]/;
const ESC2_BODY = /^[@-Z\\-_]/;

const stripTerminalEscapes = (line: string): string => {
  if (!line.includes("\x1b")) return line;
  const [head, ...parts] = line.split("\x1b");
  const initial: { readonly out: string; readonly dropSt: boolean } = {
    out: head,
    dropSt: false,
  };
  return parts.reduce((acc, part, idx) => {
    if (acc.dropSt) {
      return { out: acc.out + part.slice(1), dropSt: false };
    }
    if (part.startsWith("]")) {
      const bel = part.indexOf("\x07");
      if (bel >= 0) {
        return { out: acc.out + part.slice(bel + 1), dropSt: false };
      }
      if (parts[idx + 1]?.startsWith("\\")) {
        return { out: acc.out, dropSt: true };
      }
      return { out: acc.out, dropSt: false };
    }
    const csi = CSI_BODY.exec(part);
    if (csi !== null) {
      return { out: acc.out + part.slice(csi[0].length), dropSt: false };
    }
    const esc2 = ESC2_BODY.exec(part);
    if (esc2 !== null) {
      return { out: acc.out + part.slice(esc2[0].length), dropSt: false };
    }
    return { out: acc.out + "\x1b" + part, dropSt: false };
  }, initial).out;
};

/** Line `l` as a row can draw it: what follows its last carriage return,
 * as a terminal would leave it; its escape sequences gone; its tabs as
 * spaces to the next TAB stop; any other control character gone. */
export function drawable(l: string): string {
  const bare = stripTerminalEscapes(l).replace(/\r+$/, "");
  const shown = bare.slice(bare.lastIndexOf("\r") + 1);
  return Array.from(shown).reduce<{ readonly out: string; readonly col: number }>(
    (acc, c) => {
      if (c === "\t") {
        const pad = TAB - (acc.col % TAB);
        return { out: acc.out + " ".repeat(pad), col: acc.col + pad };
      }
      if (!/\p{Cc}/u.test(c)) {
        return { out: acc.out + c, col: acc.col + 1 };
      }
      return acc;
    },
    { out: "", col: 0 },
  ).out;
}

/** The last line of `text` with anything drawn on it, drawable and its
 * blanks trimmed: a progress line rewritten with carriage returns as it
 * was left, trailing blank lines passed over.  Its first line is left out
 * where the read started inside the file (`cut`), as it may be a line's
 * end alone.  "" for none. */
export function lastLine(text: string, cut = false): string {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= (cut ? 1 : 0); i--) {
    const l = drawable(lines[i]).trim();
    if (l) return l;
  }
  return "";
}
