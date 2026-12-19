"use client";

import Link from "next/link";

import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

export function AppHeader({
  userEmail,
  signedIn,
}: {
  userEmail: string | null;
  signedIn: boolean;
}) {
  const { t } = useLanguage();

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[linear-gradient(180deg,rgba(15,15,18,0.78),rgba(15,15,18,0.62))] backdrop-blur-[18px] backdrop-saturate-[1.2] shadow-[0_1px_0_rgba(255,255,255,0.04)]">
      <div className="mx-auto flex h-[60px] w-full max-w-[1600px] items-center justify-between gap-3 px-3 sm:px-7">
        {/* On a phone the links scroll sideways inside the bar instead of widening the page. */}
        <nav className="flex min-w-0 items-center gap-3 overflow-x-auto whitespace-nowrap text-sm [scrollbar-width:none] sm:gap-6 [&::-webkit-scrollbar]:hidden">
          <Link
            href="/dashboard"
            className="inline-flex shrink-0 items-center gap-2.5 font-semibold tracking-tight"
          >
            <span
              aria-hidden
              className="inline-block size-2 rounded-full bg-[radial-gradient(circle_at_30%_30%,#fda4af,#be123c_70%)] shadow-[0_0_8px_rgba(244,63,94,0.55)]"
            />
            {t("app.brand")}
          </Link>
          {/* Same destination as the brand link, so it is dropped on a phone. */}
          <Link
            href="/dashboard"
            className="hidden text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100 sm:inline"
          >
            {t("nav.dashboard")}
          </Link>
          <Link
            href="/workbench"
            className="text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            {t("nav.workbench")}
          </Link>
          <Link
            href="/lab"
            className="text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            {t("nav.lab")}
          </Link>
        </nav>
        <div className="flex shrink-0 items-center gap-2 text-sm sm:gap-3">
          <LanguageSwitcher />
          {signedIn ? (
            <>
              {userEmail && <span className="hidden text-neutral-500 sm:inline">{userEmail}</span>}
              <form action="/auth/signout" method="post">
                <button
                  type="submit"
                  className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
                >
                  {t("nav.signOut")}
                </button>
              </form>
            </>
          ) : (
            <Link
              href="/login"
              className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
            >
              {t("nav.signIn")}
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
