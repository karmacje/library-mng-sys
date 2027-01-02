"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icons";
import { menuItem } from "@/components/ui/menu-item";
import { readState } from "@/lib/drafts";
import { signOut, useMode, useOwnerKey } from "@/lib/session";
import { useBatch } from "@/lib/use-batch";

/** In the menu: **Sign out**, or **Leave demo**. */
export function AccountButton() {
  const demo = useMode() === "demo";
  const ownerKey = useOwnerKey();
  const { state, ready, locked, broken, adding, clear } = useBatch();
  const [asking, setAsking] = useState(false);

  async function leave() {
    // Storage that does not work must not keep anyone signed in.
    await clear({ all: true }).catch(() => {});
    signOut();
  }

  async function ask() {
    if (demo) return setAsking(true);
    // The batch may not have been read yet, or it is open in another tab: then look at what is stored.
    const batches = ready && !locked ? state : await readState(ownerKey!).catch(() => null);
    if (broken || adding || batches?.current.rows.length || batches?.next?.rows.length) setAsking(true);
    else await leave();
  }

  return (
    <>
      <MenuButton label={demo ? "Leave demo" : "Sign out"} onClick={ask} />
      <Dialog open={asking} onClose={() => setAsking(false)} title={demo ? "Leave the demo?" : "Sign out and delete the batch?"}>
        {demo ? (
          <p>Your demo batch, its photos and the books in your demo Catalog will be deleted from this device.</p>
        ) : (
          <>
            <p>Your batch is not saved yet. Its photos and everything you typed in will be deleted from this device.</p>
            <p className="mt-2 text-muted">The books in your Catalog stay.</p>
          </>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <Button variant="secondary" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button variant="danger" onClick={leave}>
            {demo ? "Leave and delete" : "Sign out and delete"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function MenuButton({ label, onClick }: { label: string; onClick: () => unknown }) {
  const running = useRef(false);
  async function click() {
    if (running.current) return; // the second tap of a double tap
    running.current = true;
    try {
      await onClick();
    } finally {
      running.current = false;
    }
  }
  return (
    <button type="button" onClick={click} className={menuItem}>
      <span className="px-4 py-0.5 md:p-0">
        <Icon name="account" />
      </span>
      {label}
    </button>
  );
}
