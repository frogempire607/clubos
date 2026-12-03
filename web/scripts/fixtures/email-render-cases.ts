// The fixed render cases the byte-identical check runs over: every stock
// template, every production shape, every edge shape, one context.
import type { EmailBlock } from "@/lib/emailBlocks";
import type { EmailRenderContext } from "@/lib/emailRender";
import { STOCK_TEMPLATES } from "@/lib/emailTemplates";
import { PROD_SHAPES, EDGE_SHAPES } from "./email-block-shapes";

export const RENDER_CTX: EmailRenderContext = {
  clubName: "Test Club & Co",
  clubLogoUrl: "https://example.com/logo.png",
  clubContact: { email: "club@example.com", phone: "555-0100", address: null, website: "https://example.com" },
  club: null,
  unsubscribeUrl: "https://example.com/unsub?t=abc",
  postalAddress: ["1 Main St", "Town, ST 00000"],
  accentColor: "#123456",
};

export function renderCases(): Array<{ name: string; blocks: EmailBlock[] }> {
  return [
    ...STOCK_TEMPLATES.map((t) => ({ name: `stock: ${t.kind}`, blocks: t.blocks })),
    ...PROD_SHAPES,
    ...EDGE_SHAPES,
  ];
}
