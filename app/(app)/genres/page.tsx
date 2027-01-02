"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { GenreEditor } from "@/components/genres/genre-editor";
import { useMode } from "@/lib/session";

/** Owner only. The menu has no entry for demo, but the address can still be typed. */
export default function GenresPage() {
  const demo = useMode() === "demo";
  const router = useRouter();
  useEffect(() => {
    if (demo) router.replace("/scan");
  }, [demo, router]);

  if (demo) return null;
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Genres</h1>
      <GenreEditor />
    </div>
  );
}
