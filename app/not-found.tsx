import Link from "next/link";

import { Logo } from "@/components/logo";
import { buttonClass } from "@/components/ui/button-class";

export default function NotFound() {
  return (
    <main className="mx-auto grid max-w-md justify-items-start gap-6 p-6">
      <Logo />
      <h1 className="text-2xl font-semibold">This page does not exist.</h1>
      <Link href="/" className={buttonClass()}>
        Go to the start
      </Link>
    </main>
  );
}
