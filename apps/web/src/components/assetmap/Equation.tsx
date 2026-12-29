"use client";

/**
 * Typeset formulas whose symbols explain themselves: hover, tap or Tab to a
 * symbol to read what it stands for. Formulas and definitions live in
 * `lib/assetmap/formulas.ts`.
 */

import "katex/dist/katex.min.css";

import katex from "katex";
import { useMemo, useState, type SyntheticEvent } from "react";

import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import { FORMULAS, VARIABLES, v, type FormulaKey, type VarKey } from "@/lib/assetmap/formulas";
import type { Language } from "@/lib/i18n/dictionary";
import { cn } from "@/lib/utils";

const escapeAttr = (x: string) => x.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function describe(key: VarKey, lang: Language) {
  const d: { name: Record<Language, string>; unit?: Record<Language, string>; def: Record<Language, string> } =
    VARIABLES[key];
  return { name: d.name[lang], unit: d.unit?.[lang], def: d.def[lang] };
}

/** KaTeX markup with each tagged symbol made focusable and named. The input is our own constant TeX. */
function render(tex: string, display: boolean, lang: Language): string {
  return katex
    .renderToString(tex, {
      displayMode: display,
      output: "html",
      strict: false,
      trust: (ctx) => ctx.command === "\\htmlData",
    })
    .replace(/ aria-hidden="true"/g, "")
    .replace(/data-var="(\w+)"/g, (tag, key: VarKey) => {
      const d = describe(key, lang);
      const label = [d.name, d.unit, d.def].filter(Boolean).join(". ");
      return `${tag} tabindex="0" role="button" aria-label="${escapeAttr(label)}"`;
    });
}

function Tex({ tex, display, lang, className }: { tex: string; display: boolean; lang: Language; className?: string }) {
  const html = useMemo(() => ({ __html: render(tex, display, lang) }), [tex, display, lang]);
  const [open, setOpen] = useState<{ el: Element; key: VarKey } | null>(null);
  const show = (e: SyntheticEvent) => {
    const el = (e.target as Element).closest("[data-var]");
    const key = el?.getAttribute("data-var");
    setOpen(el && key ? { el, key: key as VarKey } : null);
  };
  const hide = () => setOpen(null);
  const d = open && describe(open.key, lang);
  return (
    <>
      <span
        className={cn(
          "[&_[data-var]]:cursor-help [&_[data-var]]:rounded-[3px] [&_[data-var]]:text-[#f6c39a] [&_[data-var]]:outline-none",
          "[&_[data-var]:hover]:bg-[#f6c39a]/20 [&_[data-var]:focus-visible]:bg-[#f6c39a]/20",
          className,
        )}
        onMouseOver={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={show}
        dangerouslySetInnerHTML={html}
      />
      <Tooltip open={open !== null} onOpenChange={(o) => !o && hide()}>
        {open && d && (
          <TooltipContent
            anchor={open.el}
            // In fullscreen only the fullscreen element's own children are drawn.
            container={(document.fullscreenElement as HTMLElement | null) ?? document.body}
            className="pointer-events-none block max-w-[280px] text-left leading-snug"
          >
            <span className="block font-semibold">
              {d.name}
              {d.unit && <span className="font-normal opacity-70"> · {d.unit}</span>}
            </span>
            <span className="mt-0.5 block">{d.def}</span>
          </TooltipContent>
        )}
      </Tooltip>
    </>
  );
}

/** A formula on its own line, with an optional caption saying when it applies. */
export function Equation({ f, lang, caption }: { f: FormulaKey; lang: Language; caption?: string }) {
  return (
    <span className="block">
      {caption && <span className="block text-[11px] opacity-80">{caption}</span>}
      <Tex
        tex={FORMULAS[f]}
        display
        lang={lang}
        className="block overflow-x-auto overflow-y-hidden py-1 text-foreground [&_.katex-display>.katex]:text-left [&_.katex-display]:my-0 [&_.katex-display]:text-left [&_.katex]:text-[1.08em]"
      />
    </span>
  );
}

/** One symbol inside a sentence. */
export function Sym({ k, lang }: { k: VarKey; lang: Language }) {
  return <Tex tex={v(k)} display={false} lang={lang} className="[&_.katex]:text-[1.05em]" />;
}
