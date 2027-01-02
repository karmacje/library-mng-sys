"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { SignIn } from "@/components/auth/sign-in";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { canSignIn, startDemo, useMode } from "@/lib/session";

/** The first screen: `/`, and any other page while nobody is signed in and the demo is not chosen. */
export function Welcome() {
  const mode = useMode();
  const router = useRouter();
  const path = usePathname();
  const [signingIn, setSigningIn] = useState(false);
  useEffect(() => {
    if (mode === "owner") router.replace("/scan");
  }, [mode, router]);

  function tryDemo() {
    startDemo();
    // Shown in place of another page without a connection: that page then shows the demo.
    if (path === "/" || navigator.onLine) router.push("/scan");
  }

  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center p-4">
      <div className="grid gap-6 rounded-2xl border border-line bg-paper p-6">
        <h1 className="text-xl">
          <Logo />
        </h1>
        <p className="text-muted">Photograph the covers of your books, and this app catalogs them for you.</p>
        {/* Their place is kept while the mode is not known, and while the owner is sent on. */}
        <div className={`grid gap-3 ${mode === "loading" || mode === "owner" ? "invisible" : ""}`}>
          <Button disabled={!canSignIn} onClick={() => setSigningIn(true)}>
            {canSignIn ? "Sign in" : "Sign-in is not set up"}
          </Button>
          <Button variant="secondary" onClick={tryDemo}>
            Try demo
          </Button>
        </div>
      </div>
      <SignIn open={signingIn} onClose={() => setSigningIn(false)} onDone={() => setSigningIn(false)} />
    </main>
  );
}
