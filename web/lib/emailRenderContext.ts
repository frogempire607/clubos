// The render context a composer-side render uses: test send and the live
// preview. Both must show EXACTLY what a member will receive, so they build
// the context here, once, instead of each keeping its own copy.

import type { EmailRenderContext } from "@/lib/emailRender";
import { publicClubLogoUrl } from "@/lib/clubLogo";
import { resolvePostalAddressLines } from "@/lib/emailPostalAddress";

/** The club columns clubRenderContext reads. Use as a Prisma `select`. */
export const CLUB_RENDER_SELECT = {
  id: true, name: true, primaryColor: true, timezone: true,
  contactEmail: true, contactPhone: true, websiteUrl: true,
  publicEmail: true, publicPhone: true,
  mailingAddress: true, mailingAddress2: true, mailingCity: true,
  mailingState: true, mailingZip: true, mailingCountry: true,
  logoUrl: true, emailFromName: true, emailReplyTo: true,
} as const;

export interface RenderClub {
  id: string;
  name: string;
  primaryColor: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  publicEmail: string | null;
  publicPhone: string | null;
  mailingAddress: string | null;
  mailingAddress2: string | null;
  mailingCity: string | null;
  mailingState: string | null;
  mailingZip: string | null;
  mailingCountry: string | null;
  logoUrl: string | null;
}

/**
 * Context for a render that is not going to a member: no unsubscribe link
 * (a test send is not marketing to the tester, and a preview is not sent).
 * Contact lines are public-first with the admin contact as fallback — the
 * same rule the bulk send applies.
 */
export function clubRenderContext(club: RenderClub): EmailRenderContext {
  return {
    clubName: club.name,
    clubLogoUrl: publicClubLogoUrl(club.id, club.logoUrl),
    clubContact: {
      email: club.publicEmail ?? club.contactEmail,
      phone: club.publicPhone ?? club.contactPhone,
      website: club.websiteUrl,
      address: null, // renderContact builds it from club.mailing*
    },
    club,
    unsubscribeUrl: null,
    postalAddress: resolvePostalAddressLines(club),
    accentColor: club.primaryColor,
  };
}
