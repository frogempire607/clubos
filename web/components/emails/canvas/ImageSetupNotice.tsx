"use client";

import { ImageOff } from "lucide-react";
import type { ImageSetupStatus } from "@/lib/emailImageSetup";

// One clear notice when images can't be added yet. Staff get one sentence
// (lib/emailImageSetup.ts never gives them the setting's name); the owner
// gets the exact steps.
export function ImageSetupNotice({ status }: { status: ImageSetupStatus }) {
  if (status.configured) return null;
  return (
    <div role="status" className="text-left rounded-lg border border-orange-accent/40 bg-orange-accent/10 px-3 py-2.5 text-sm text-text-primary">
      <div className="flex items-start gap-2">
        <ImageOff className="h-4 w-4 mt-0.5 shrink-0 text-orange-accent" />
        <div>
          <p>{status.message}</p>
          {status.steps && (
            <ol className="mt-1.5 list-decimal pl-5 space-y-0.5 text-xs text-text-muted">
              {status.steps.map((s) => <li key={s}>{s}</li>)}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
