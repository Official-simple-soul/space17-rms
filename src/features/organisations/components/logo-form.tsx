"use client";

import { ImageUp, Trash2 } from "lucide-react";
import { useRef, useTransition } from "react";
import { toast } from "sonner";
import { OrgMark, type OrgSummary } from "@/components/layout/org-mark";
import { Button } from "@/components/ui/button";
import { saveLogo } from "../actions";
import { LOGO_EDGE } from "../schema";

/** Fits any image into a square PNG with a clear background, so every logo looks the same size. */
async function squarePng(file: File): Promise<Blob | null> {
  try {
    const image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = LOGO_EDGE;
    const scale = Math.min(LOGO_EDGE / image.width, LOGO_EDGE / image.height);
    const [w, h] = [image.width * scale, image.height * scale];
    canvas.getContext("2d")?.drawImage(image, (LOGO_EDGE - w) / 2, (LOGO_EDGE - h) / 2, w, h);
    image.close();
    return await new Promise((done) => canvas.toBlob(done, "image/png"));
  } catch {
    return null;
  }
}

export function LogoForm({ org }: { org: OrgSummary }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();

  const run = (form: FormData | null) =>
    start(async () => {
      const result = await saveLogo(org.slug, form);
      if (result.ok) toast.success(result.message);
      else toast.error(result.message ?? "Something went wrong. Please try again.");
    });

  async function choose(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      toast.error("Choose a PNG, JPG or WebP image.");
      return;
    }
    const png = await squarePng(file);
    if (!png) {
      toast.error("That image couldn't be read. Try another.");
      return;
    }
    const form = new FormData();
    form.set("logo", new File([png], "logo.png", { type: "image/png" }));
    run(form);
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      <OrgMark org={org} className="border-line size-16 rounded-xl border text-xl" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Logo</p>
        <p className="text-muted text-xs">
          Shown beside your name in the menu and on report PDFs. A square PNG, JPG or WebP works
          best.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            aria-label="Logo image"
            onChange={(e) => choose(e.target.files?.[0])}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={pending}
            onClick={() => input.current?.click()}
          >
            <ImageUp className="size-4" aria-hidden />
            {org.logo_path ? "Change logo" : "Upload logo"}
          </Button>
          {org.logo_path && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => run(null)}
            >
              <Trash2 className="size-4" aria-hidden />
              Remove
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
