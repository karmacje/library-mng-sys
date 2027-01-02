"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";

import { Welcome } from "@/components/auth/welcome";
import { EmptyMenu, Menu } from "@/components/menu";
import { Messages, MessagesProvider } from "@/lib/messages";
import { useMode, useOwnerKey } from "@/lib/session";
import { TaxonomyProvider } from "@/lib/taxonomy";
import { BatchProvider } from "@/lib/use-batch";

export default function AppLayout({ children }: { children: ReactNode }) {
  const mode = useMode();
  const ownerKey = useOwnerKey();
  const router = useRouter();
  useEffect(() => {
    // Without a connection the browser would show its own error page instead.
    if (mode === "none" && navigator.onLine) router.replace("/");
  }, [mode, router]);

  if (mode === "none") return <Welcome />;
  // Never the wrong mode: nothing is shown until it is known.
  if (!ownerKey) return <EmptyMenu />;
  // Another person: everything starts anew, also the genre list and the message on the screen.
  return (
    <MessagesProvider key={ownerKey}>
      <TaxonomyProvider>
        <BatchProvider ownerKey={ownerKey}>
          <Menu />
          <main className="px-4 pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:ml-56 md:px-8 md:pb-10">
            <div className="mx-auto max-w-5xl">
              <Messages />
              {children}
            </div>
          </main>
        </BatchProvider>
      </TaxonomyProvider>
    </MessagesProvider>
  );
}
