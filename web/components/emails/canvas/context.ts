"use client";

// What the block views inside the canvas need from the page around them.
// Node views render through portals inside <EditorContent>, so a React
// context set above the editor reaches them.

import { createContext, useContext } from "react";
import type { ImageSetupStatus } from "@/lib/emailImageSetup";

export interface ClubContactInfo {
  hasLogo: boolean;
  logoUrl: string | null;
  primaryColor: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  hasMailingAddress: boolean;
}

export interface CanvasContextValue {
  clubInfo: ClubContactInfo | null;
  /** null while loading. */
  imageSetup: ImageSetupStatus | null;
  /** Upload one image and return the signed URL an inbox can load. */
  uploadImage: (file: File) => Promise<string>;
}

export const CanvasContext = createContext<CanvasContextValue>({
  clubInfo: null,
  imageSetup: null,
  uploadImage: async () => { throw new Error("Image upload is not available here."); },
});

export const useCanvas = () => useContext(CanvasContext);

/** Thrown by uploadImage when the image setting is off — the view shows the setup notice. */
export class ImagesNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImagesNotConfiguredError";
  }
}
