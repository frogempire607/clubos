/**
 * EmailBlock[] ⇄ canvas-editor document, and the renderer's bytes.
 *
 *   npx tsx scripts/email-doc-tests.ts
 *
 * §1 every block type round-trips (each optional key present and absent)
 * §2 real production shapes (templates + drafts) and every stock template
 *    round-trip
 * §3 anything the editor cannot represent survives verbatim as a locked block
 * §4 the renderer's output for every existing case is byte-identical to the
 *    snapshot taken on the unchanged renderer (scripts/fixtures/
 *    email-render-baseline.json) — and so is the output after a trip through
 *    the editor
 * §5 the new, additive shapes (quote, colour, nested list) render, validate
 *    and convert
 *
 * Pure: no database, no DOM, no network.
 */
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import type { EmailBlock } from "@/lib/emailBlocks";
import { validateEmailBlocks, blocksToPlainText } from "@/lib/emailBlocks";
import { renderEmail } from "@/lib/emailRender";
import {
  blocksFromDoc,
  docFromBlocks,
  isRepresentable,
  normalizeBlocksForCompare,
  N,
} from "@/lib/emailDoc";
import { PROD_SHAPES, EDGE_SHAPES } from "./fixtures/email-block-shapes";
import { renderCases, RENDER_CTX } from "./fixtures/email-render-cases";
import { STOCK_TEMPLATES } from "@/lib/emailTemplates";

let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
}
const json = (v: unknown) => JSON.stringify(v);
const roundTrip = (blocks: unknown) => blocksFromDoc(docFromBlocks(blocks));
// Doc JSON must survive serialisation too (it is what an editor is fed).
const roundTripViaJson = (blocks: unknown) => blocksFromDoc(JSON.parse(JSON.stringify(docFromBlocks(blocks))));
const sameBlocks = (a: unknown, b: unknown) => json(normalizeBlocksForCompare(a)) === json(normalizeBlocksForCompare(b));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function main() {
  console.log("\n§1 every block type round-trips");
  const one: Array<[string, EmailBlock]> = [];
  for (const b of EDGE_SHAPES[0].blocks) one.push([`${b.type} ${json(b).slice(0, 70)}`, b]);
  // Each block between two dividers, so a lone empty paragraph is not read
  // as "the body is empty" (see the next checks).
  const hr: EmailBlock = { type: "divider" };
  for (const [label, b] of one) {
    const back = roundTrip([hr, b, hr]);
    check(label, sameBlocks(back, [hr, b, hr]), `got ${json(back)}`);
  }
  check("an empty body stays empty", json(roundTrip([])) === "[]");
  check("a body of one empty paragraph is an empty body", json(blocksFromDoc({ type: "doc", content: [{ type: "paragraph" }] })) === "[]");
  check("a centred empty paragraph is kept (it was chosen)",
    json(blocksFromDoc({ type: "doc", content: [{ type: "paragraph", attrs: { textAlign: "center" } }] })) === json([{ type: "paragraph", runs: [], align: "center" }]));
  check("the whole every-field set round-trips in one document", sameBlocks(roundTrip(EDGE_SHAPES[0].blocks), EDGE_SHAPES[0].blocks));
  check("…and through JSON serialisation", sameBlocks(roundTripViaJson(EDGE_SHAPES[0].blocks), EDGE_SHAPES[0].blocks));
  check("a run stored with bold:false comes back without the key (renders the same)",
    json(roundTrip([{ type: "paragraph", runs: [{ kind: "text", text: "x", bold: false }] }])) === json([{ type: "paragraph", runs: [{ kind: "text", text: "x" }] }]));
  check("\"\\n\" inside a bold run stays one bold run",
    json(roundTrip([{ type: "paragraph", runs: [{ kind: "text", text: "a\nb", bold: true }] }])) === json([{ type: "paragraph", runs: [{ kind: "text", text: "a\nb", bold: true }] }]));
  const doc = docFromBlocks([{ type: "paragraph", runs: [{ kind: "text", text: "Thanks,\nThe team" }] }]);
  check("a line break inside a run is a hard break in the editor",
    doc.content![0].content!.map((n) => n.type).join(",") === "text,hardBreak,text");

  console.log("\n§2 real saved drafts and templates (production shapes) round-trip");
  for (const s of [...PROD_SHAPES, ...STOCK_TEMPLATES.map((t) => ({ name: `stock: ${t.kind}`, blocks: t.blocks }))]) {
    check(s.name, sameBlocks(roundTripViaJson(s.blocks), s.blocks));
    check(`${s.name} — nothing locked`, docFromBlocks(s.blocks).content!.every((n) => n.type !== N.locked));
  }

  console.log("\n§3 what the editor cannot represent survives verbatim");
  const strange: unknown[] = [
    { type: "twoColumn", left: [{ type: "paragraph", runs: [] }], right: [] },
    { type: "heading", level: 4, text: "level four" },
    { type: "image", src: "https://example.com/x.png", alt: "", caption: "an extra key" },
    { type: "paragraph", runs: [{ kind: "token", name: "member_first_name" }] },
    { type: "button", text: "Go", href: "https://example.com", color: "#ff00ff" },
    { type: "list", style: "bulleted", items: [] },
    { type: "list", style: "bulleted", items: [[], []], indents: [1, 0] },
    { type: "spacer", height: null },
    null,
  ];
  for (const b of strange) {
    check(`locked, not dropped: ${json(b)}`, !isRepresentable(b) && docFromBlocks([b]).content![0].type === N.locked);
  }
  const mixed = [EDGE_SHAPES[0].blocks[3], ...strange, EDGE_SHAPES[0].blocks[4]];
  check("a body mixing known and unknown blocks comes back identical, in order", sameBlocks(roundTripViaJson(mixed), mixed));

  console.log("\n§4 the renderer's bytes have not moved");
  const baseline = JSON.parse(readFileSync(join(__dirname, "fixtures", "email-render-baseline.json"), "utf8")) as Record<string, { html: string; text: string }>;
  const cases = renderCases();
  check(`baseline covers all ${cases.length} cases`, cases.every((c) => baseline[c.name]));
  for (const c of cases) {
    const now = await renderEmail(c.blocks, RENDER_CTX);
    const viaEditor = await renderEmail(roundTripViaJson(c.blocks), RENDER_CTX);
    check(`${c.name}: HTML + text byte-identical to the pre-change renderer`,
      sha(now.html) === baseline[c.name]?.html && sha(now.text) === baseline[c.name]?.text);
    check(`${c.name}: byte-identical after a trip through the editor`, viaEditor.html === now.html && viaEditor.text === now.text);
  }

  console.log("\n§5 additive shapes: quote, colour, nested lists");
  const added: EmailBlock[] = [
    { type: "quote", runs: [{ kind: "text", text: "Be early.\nBring water.", italic: true }], align: "center" },
    { type: "quote", runs: [] },
    { type: "paragraph", runs: [{ kind: "text", text: "red", color: "#DC2626" }, { kind: "link", text: "violet link", href: "https://example.com", color: "#6D5DF6" }] },
    { type: "list", style: "numbered", items: [[{ kind: "text", text: "a" }], [{ kind: "text", text: "a.1" }], [{ kind: "text", text: "a.1.1" }], [{ kind: "text", text: "b" }]], indents: [0, 1, 2, 0] },
  ];
  check("validator accepts them", validateEmailBlocks(added).ok);
  check("they round-trip through the editor", sameBlocks(roundTripViaJson(added), added));
  const r = await renderEmail(added, RENDER_CTX);
  check("quote renders with a left rule and line breaks", /border-left:3px solid[^"]*"[^>]*>[\s\S]*Be early\.<br\s*\/?>Bring water\./.test(r.html));
  check("colour renders as a style on the run", /style="color:#DC2626">red</.test(r.html) && /<a href="https:\/\/example\.com"[^>]*style="color: ?#6D5DF6;?"[^>]*>violet link</.test(r.html));
  check("a nested list nests", /<li[^>]*>a<ol[^>]*><li[^>]*>a\.1<ol/.test(r.html.replace(/\s+/g, " ").replace(/> </g, "><")));
  const bad = await renderEmail([{ type: "paragraph", runs: [{ kind: "text", text: "x", color: "red;background:url(x)" }] }], RENDER_CTX);
  check("a colour that is not #rrggbb never reaches a style attribute", !/background:url/.test(bad.html));
  const text = blocksToPlainText(added);
  check("plain text: quote lines are prefixed, nested items indented", /> Be early\.\n> Bring water\./.test(text) && /\n {2}2\. a\.1\n {4}3\. a\.1\.1/.test(text));

  console.log(`\n${failed ? "✗" : "✓"} email-doc-tests: ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
