// Real EmailBlock[] SHAPES from production, read-only (2026-12-03).
//
// Read with a SELECT over email_templates.bodyJson and announcements.bodyJson
// (status DRAFT) — 15 templates, 4 drafts. The structure is kept exactly:
// which keys are present and which are absent (`align` missing on most
// paragraphs and on h2/h3), bold and link runs, "\n" inside a run, emoji,
// curly quotes, zero-width spaces pasted from a website, logo at the END of
// the body, contact field sets. The WORDS are replaced, because drafts carry
// a coach's email address and club-specific text that has no business in a
// test file. Stock templates are covered separately from lib/emailTemplates.

import type { EmailBlock } from "@/lib/emailBlocks";

const P = (text: string, extra: Record<string, unknown> = {}) => ({ kind: "text", text, ...extra });

export const PROD_SHAPES: Array<{ name: string; blocks: EmailBlock[] }> = [
  {
    name: "template: general announcement (run with \\n)",
    blocks: [
      { type: "logo", align: "left", width: 160 },
      { text: "Hi {{member_first_name}},", type: "heading", align: "left", level: 1 },
      { runs: [P("Write your message here. Use blocks above to add lists, buttons, or links.")], type: "paragraph", align: "left" },
      { runs: [P("Thanks,\nThe {{club_name}} team")], type: "paragraph", align: "left" },
      { type: "contact", fields: ["name", "email", "phone", "address"] },
    ] as EmailBlock[],
  },
  {
    name: "template: numbered list + button",
    blocks: [
      { type: "logo", align: "left", width: 160 },
      { text: "Welcome to {{club_name}}", type: "heading", align: "left", level: 1 },
      { runs: [P("Hi {{member_first_name}}, we’re glad you’re here:")], type: "paragraph", align: "left" },
      { type: "list", items: [[P("Check the schedule.")], [P("Meet your coach: {{coach_name}}.")], [P("Reach out any time.")]], style: "numbered" },
      { href: "{{registration_link}}", text: "Register now", type: "button", align: "left", color: "brand" },
      { type: "contact", fields: ["name", "email", "phone", "address"] },
    ] as EmailBlock[],
  },
  {
    name: "template: custom, one long paragraph, contact without address",
    blocks: [
      { type: "logo", align: "left", width: 160 },
      { text: "Hello,", type: "heading", align: "left", level: 1 },
      { runs: [P("Lorem ipsum [TOURNAMENT NAME] on [DATE] — dolor sit amet!Information:Date: [DATE] Location: [LOCATION] Cost: [COST]Thank you, Coach")], type: "paragraph", align: "left" },
      { type: "contact", fields: ["name", "email", "phone"] },
    ] as EmailBlock[],
  },
  {
    name: "draft 1: bold runs, paragraphs with no align key",
    blocks: [
      { type: "logo", align: "left", width: 160 },
      { text: "Hi {{athlete_first_name}},", type: "heading", align: "left", level: 1 },
      { runs: [P("Practice today is canceled", { bold: true }), P(" due to camp this weekend.")], type: "paragraph", align: "left" },
      { runs: [P("For anyone with a "), P("weekend membership", { bold: true }), P(", we will add an extra week.")], type: "paragraph" },
      { runs: [P("Starting "), P("Monday, August 24", { bold: true }), P(", practice returns to "), P("6:30–8:30 PM", { bold: true }), P(".")], type: "paragraph" },
      { runs: [P("See you in the room!")], type: "paragraph" },
      { type: "contact", fields: ["name", "email", "phone", "address", "website"] },
    ] as EmailBlock[],
  },
  {
    name: "draft 2: h3 without align, bulleted + numbered lists with bold, zero-width spaces, logo at end",
    blocks: [
      { text: "Hi {{member_first_name}},", type: "heading", align: "left", level: 1 },
      { runs: [P("Some exciting "), P("opportunities", { bold: true }), P(" are coming. Contact coach@example.com.")], type: "paragraph", align: "left" },
      { text: "Upcoming Events", type: "heading", level: 3 },
      { type: "list", items: [[P("Open / D​​uals", { bold: true }), P(" – November 6th")], [P("Winter Open", { bold: true }), P(" – December 27, 2026")]], style: "bulleted" },
      { text: "IMPORTANT: Registration ", type: "heading", level: 3 },
      { runs: [P("Registering "), P("DOES NOT", { bold: true }), P(" register you officially.")], type: "paragraph" },
      { type: "list", items: [[P("To coordinate travel. ")], [P("To prepare coaching.")]], style: "numbered" },
      { type: "logo", align: "left", width: 160 },
      { type: "contact", fields: ["name", "email", "phone"] },
    ] as EmailBlock[],
  },
  {
    name: "draft 3: link runs, emoji, bold-before-link",
    blocks: [
      { text: "Hi {{member_first_name}},", type: "heading", align: "left", level: 1 },
      { runs: [P("We have "), P("3 BIG announcements", { bold: true }), P(" 💪")], type: "paragraph", align: "left" },
      { text: "1. Clinic – THIS SUNDAY", type: "heading", level: 3 },
      { runs: [P("Requirements: ", { bold: true }), { kind: "link", href: "http://example.com/criteria.pdf", text: "http://example.com/criteria.pdf" }], type: "paragraph" },
      { text: "3. Our FIRST Tournament! 🐸", type: "heading", level: 3 },
      { runs: [P("Register here:", { bold: true }), P(" "), { kind: "link", href: "https://example.com/events/1373", text: "https://example.com/events/1373" }], type: "paragraph" },
      { type: "logo", align: "left", width: 160 },
      { type: "contact", fields: ["name", "email", "phone"] },
    ] as EmailBlock[],
  },
  {
    name: "draft 4: h2 headings without align, several bulleted lists",
    blocks: [
      { text: "Hi {{member_first_name}},", type: "heading", align: "left", level: 1 },
      { runs: [P("We do our best to stay open year-round.Please scroll to your class below.")], type: "paragraph", align: "left" },
      { text: "Group A — No Practice", type: "heading", level: 2 },
      { type: "list", items: [[P("Wednesday, November 11 — Holiday")], [P("Sunday, November 15 — Clinic")]], style: "bulleted" },
      { text: "Group B — No Practice", type: "heading", level: 2 },
      { type: "list", items: [[P("Thursday, November 26 — Thanksgiving Day")]], style: "bulleted" },
      { type: "logo", align: "left", width: 160 },
      { type: "contact", fields: ["name", "email", "phone"] },
    ] as EmailBlock[],
  },
];

// Every other field the DSL allows, so each block type is covered with its
// optional keys both present and absent.
export const EDGE_SHAPES: Array<{ name: string; blocks: EmailBlock[] }> = [
  {
    name: "every block type, every optional field",
    blocks: [
      { type: "logo" },
      { type: "logo", align: "center", height: 80 },
      { type: "logo", align: "right", width: 200, height: 60 },
      { type: "heading", level: 2, text: "Centered", align: "center" },
      { type: "heading", level: 3, text: "Right & <escaped>", align: "right" },
      { type: "paragraph", runs: [] },
      { type: "paragraph", runs: [P("all three", { bold: true, italic: true, underline: true }), P(" then plain")], align: "center" },
      { type: "paragraph", runs: [{ kind: "link", href: "https://example.com/a?b=1&c=2", text: "bold link", bold: true }, P("\n"), { kind: "link", href: "https://example.com", text: "plain link" }], align: "right" },
      { type: "list", style: "bulleted", items: [[], [P("one")], [P("two", { italic: true }), { kind: "link", href: "https://example.com", text: " link" }]] },
      { type: "button", text: "Go", href: "https://example.com" },
      { type: "button", text: "Lime", href: "https://example.com", align: "center", color: "lime" },
      { type: "button", text: "Orange", href: "https://example.com", align: "right", color: "orange" },
      { type: "button", text: "Charcoal", href: "https://example.com", color: "charcoal" },
      { type: "image", src: "https://example.com/a.png", alt: "" },
      { type: "image", src: "https://example.com/b.png", alt: "A team photo", width: 300, align: "center", href: "https://example.com" },
      { type: "image", src: "", alt: "" },
      { type: "divider" },
      { type: "spacer" },
      { type: "spacer", height: 48 },
      { type: "contact", fields: [] },
      { type: "contact", fields: ["website"] },
    ] as EmailBlock[],
  },
  { name: "empty body", blocks: [] },
];
