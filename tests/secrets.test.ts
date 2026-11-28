/**
 * A redacted value must never be handed to a copy button.
 *
 * The API key is shown as its first and last four characters — `Adx7…PNip` — so you can tell which key a
 * connector holds without the key being on screen. That part is right. What was wrong is that a copy
 * button sat beside it and copied exactly that string, ellipsis and all.
 *
 * The result is the worst kind of bug: the product tells you nothing is wrong. You press copy, you paste
 * what you were given, the endpoint answers "invalid API key", and every piece of evidence says the key
 * is broken. It is not. The button handed over a redaction.
 *
 * The rule this file enforces is the general one rather than the two places it happened:
 *
 *   **Nothing whose name says it is masked may reach a control whose job is to copy it.**
 *
 * The last time a check was written for one file instead of for the mistake, the same fault sat in
 * another file for four days and broke the chat list. So this reads every component in the platform.
 *
 *   npx tsx tests/secrets.test.ts
 */
import { readFileSync, readdirSync, statSync } from "fs";

let fails = 0;
const ok = (name: string, cond: boolean, why = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !why ? "" : `\n${why}`}`);
};

const walk = (dir: string): string[] => {
  const out: string[] = [];
  const go = (d: string) => {
    for (const e of readdirSync(d)) {
      if (e === "node_modules" || e === ".next") continue;
      const p = `${d}/${e}`;
      if (statSync(p).isDirectory()) go(p);
      else if (/\.tsx?$/.test(p)) out.push(p);
    }
  };
  try {
    go(dir);
  } catch {
    /* reported by the file-count check below */
  }
  return out;
};

const files = walk("src");
ok(`the platform's components were found and read (${files.length} files)`, files.length > 50, "a scan that reads nothing passes everything");

/**
 * Every control whose purpose is to put a value on the clipboard, with the expression it is given.
 * `CopyRow` renders a `<Copy>`, so both spellings count.
 */
const COPY_CONTROLS = [/<CopyRow\b[^>]*?\bvalue=\{([^}]*)\}/gs, /<Copy\b[^>]*?\btext=\{([^}]*)\}/gs];
/** A name that says the thing has already been redacted. */
const REDACTED = /mask(ed)?\b/i;

const offences: string[] = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const re of COPY_CONTROLS) {
    for (const m of src.matchAll(re)) {
      const expr = m[1].trim();
      if (!REDACTED.test(expr)) continue;
      const line = src.slice(0, m.index).split("\n").length;
      offences.push(`        ${file}:${line}  copies ${expr}`);
    }
  }
}

ok(
  "no copy control is given a masked value",
  offences.length === 0,
  `${offences.join("\n")}\n\n` +
    "        A mask is not the value. Copying it gives the person something that looks right,\n" +
    "        pastes right, and is rejected — so the key looks broken when the button was.\n" +
    "        Show it with MaskedRow, which has no copy button, and point at Rotate secret."
);

/* the component that replaced it must not quietly grow one */
const page = readFileSync("src/app/app/integrations/page.tsx", "utf8");
const masked = page.slice(page.indexOf("function MaskedRow"), page.indexOf("const HELP"));
ok("MaskedRow exists", masked.length > 0, "the masked values have nowhere safe to be shown");
ok("…and offers no way to copy what it shows", !/<Copy\b/.test(masked), "that is the entire reason it exists");
ok("…and says why the value looks like that", /Hidden for safety/.test(page), "a redaction with no explanation reads as a broken value");

/* the mask itself: four, an ellipsis, four — the shape the explanations above describe */
const crypto = readFileSync("server/lib/crypto.ts", "utf8");
ok(
  "the mask is still first-four…last-four",
  /s\.slice\(0, 4\)\}…\$\{s\.slice\(-4\)/.test(crypto),
  "the wording shown to people describes this exact shape; change one and change the other"
);

/*
 * Anything that sends somebody to the Setup tab for the key must say that the tab shows it redacted.
 *
 * Stated as a rule about pointing rather than about one error string, so it holds for any message added
 * later. The AI endpoint's own refusals are not in scope and should not be: those keys are stored hashed,
 * are genuinely unrecoverable, and have nothing to do with this tab.
 */
const pointers = [...walk("server"), ...files]
  .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/"[^"]*Setup tab[^"]*"/g)].map((m) => ({ file, text: m[0] })))
  /* only what points at the key itself: the Callback URL and the Meta verify token are shown there in
     full, so a message sending somebody to fetch those is correct as written */
  .filter((p) => /\b(api key|secret)\b/i.test(p.text));
ok(`messages pointing at the Setup tab were found (${pointers.length})`, pointers.length >= 2, "nothing matched — the scan is not looking where it thinks");
ok(
  "every one of them says the key shown there is only partial",
  pointers.every((p) => /only partly|not the key/i.test(p.text)),
  `${pointers.filter((p) => !/only partly|not the key/i.test(p.text)).map((p) => `        ${p.file}: ${p.text}`).join("\n")}\n\n` +
    '        Sending somebody to copy the key from a tab that shows a redaction is how this\n' +
    '        survived being reported as "the API key is not correct".'
);

/* rotating is the way to get a usable key, so it must not happen on a single stray click */
ok(
  "rotating a secret asks before it replaces a live key",
  /if \(!rotating\) return setRotating\(true\)/.test(page),
  "this cannot be undone and the old key stops working the instant it runs"
);

/**
 * The scan has to be able to fail, or it is decoration: the exact line that caused this, run through
 * the same matcher.
 */
const SPECIMEN = `<CopyRow label="Secret / API key" value={c.secretMasked} />`;
ok(
  "the scan catches the line that caused this",
  COPY_CONTROLS.some((re) => [...SPECIMEN.matchAll(new RegExp(re.source, re.flags))].some((m) => REDACTED.test(m[1]))),
  "the matcher no longer recognises the bug it was written for"
);

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
