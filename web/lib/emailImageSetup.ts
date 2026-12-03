// What a person sees when email images are not switched on yet.
//
// Images in an email are signed links (lib/emailImages.ts), and signing
// needs one server setting. Staff can do nothing about that setting, so
// they get one plain sentence and who to ask. The owner can, so the owner
// gets the exact steps. The setting's name is never shown to staff.

export const IMAGE_SETUP_STAFF_MESSAGE =
  "Images need one setting turned on — ask the account owner.";

export const IMAGE_SETUP_OWNER_STEPS = [
  "Open your Netlify site → Site configuration → Environment variables.",
  "Add a variable named EMAIL_IMAGE_SECRET.",
  "Give it a long random value (at least 32 characters) and never change it later — changing it breaks images in emails already sent.",
  "Redeploy the site. Images then work in every email.",
] as const;

export interface ImageSetupStatus {
  configured: boolean;
  /** True only for the owner — the one person who can change the setting. */
  canConfigure: boolean;
  message: string | null;
  steps: string[] | null;
}

export function imageSetupStatus(configured: boolean, role: string | null | undefined): ImageSetupStatus {
  if (configured) return { configured: true, canConfigure: role === "OWNER", message: null, steps: null };
  if (role === "OWNER") {
    return {
      configured: false,
      canConfigure: true,
      message: "Images in email need one setting turned on. It takes about two minutes:",
      steps: [...IMAGE_SETUP_OWNER_STEPS],
    };
  }
  return { configured: false, canConfigure: false, message: IMAGE_SETUP_STAFF_MESSAGE, steps: null };
}
