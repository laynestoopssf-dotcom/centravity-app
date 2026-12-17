import { Eye, LayoutDashboard, Clock } from "lucide-react";
import Link from "next/link";

// GET /demo lands here when the browser already holds a real agency session (or the visitor hit the demo
// sign-in rate limit). Plain <a> links on purpose: a prefetched /demo?force=1 would switch sessions.

export default async function DemoSwitchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const limited = typeof params.limited === "string" ? Math.max(1, Number.parseInt(params.limited, 10) || 60) : 0;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-800/90 p-8 shadow-2xl shadow-black/40">
        {limited ? (
          <div className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10">
              <Clock className="h-6 w-6 text-amber-300" aria-hidden />
            </div>
            <h1 className="text-xl font-bold text-white">Too many demo launches</h1>
            <p className="mt-2 text-sm text-slate-400">
              Your network opened the live demo a lot in the last few minutes. Try again in about {Math.ceil(limited / 60)} minute{limited > 60 ? "s" : ""}.
            </p>
            <Link href="/" className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500">
              Back to Sign In
            </Link>
          </div>
        ) : (
          <>
            <div className="mb-6 text-center">
              <h1 className="text-2xl font-bold tracking-tight text-white">You&apos;re already signed in</h1>
              <p className="mt-2 text-sm text-slate-400">Head back to your own agency, or explore the read-only live demo agency instead.</p>
            </div>
            <div className="space-y-3">
              <a
                href="/dashboard"
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500"
              >
                <LayoutDashboard className="h-4 w-4" aria-hidden />
                Continue to Your Agency Dashboard
              </a>
              <a
                href="/demo?force=1"
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600 bg-slate-900/60 px-4 py-3 text-sm font-semibold text-slate-100 transition hover:border-slate-500 hover:bg-slate-900"
              >
                <Eye className="h-4 w-4" aria-hidden />
                Switch to Public Read-Only Demo
              </a>
            </div>
            <p className="mt-4 text-center text-xs text-slate-400">
              Switching signs you out of your account in this browser only. Your other devices stay signed in.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
