import { cn } from "@/lib/utils";

/**
 * Page-level hero. Title + supporting paragraph + optional metric strip.
 * Used at the top of /dashboard, /workbench, /lab, /login to anchor the
 * shared aesthetic.
 */
export function PageHeader({
  title,
  description,
  metrics,
  actions,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  metrics?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("mb-8 space-y-4", className)}>
      {/* On a phone the actions sit under the title instead of widening the page. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 space-y-2">
          <h1 className="bg-gradient-to-b from-white to-slate-300 bg-clip-text text-3xl font-semibold leading-[1.05] tracking-[-0.028em] text-transparent md:text-4xl">
            {title}
          </h1>
          {description && (
            <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {metrics && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{metrics}</div>
      )}
    </header>
  );
}
