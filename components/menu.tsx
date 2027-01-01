"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { AccountButton } from "@/components/auth/account-button";
import { Logo } from "@/components/logo";
import { Icon } from "@/components/ui/icons";
import { menuItem } from "@/components/ui/menu-item";
import { useMode } from "@/lib/session";

const BAR =
  "fixed inset-x-0 bottom-0 z-20 border-t border-line bg-paper px-1 pb-[env(safe-area-inset-bottom)] " +
  "md:inset-y-0 md:right-auto md:w-56 md:border-t-0 md:border-r md:p-4";

/** The place of the menu while nobody knows yet who uses the app. */
export const EmptyMenu = () => <div className={`${BAR} min-h-14`} />;

/** At the side on wide screens. Below 768 px at the bottom, in five equal columns with Scan in the middle. */
export function Menu() {
  const owner = useMode() === "owner";
  return (
    <nav aria-label="Menu" className={BAR}>
      <div className="hidden px-3 pt-2 pb-6 md:block">
        <Logo />
      </div>
      <ul className="grid grid-cols-5 md:flex md:flex-col md:gap-1">
        <li className="col-start-3 row-start-1">
          <MenuLink href="/scan" icon="scan" label="Scan" />
        </li>
        <li className={`col-start-1 row-start-1 ${owner ? "" : "col-span-2"}`}>
          <MenuLink href="/catalog" icon="catalog" label="Catalog" />
        </li>
        {owner && (
          <li className="col-start-2 row-start-1">
            <MenuLink href="/genres" icon="genres" label="Genres" />
          </li>
        )}
        <li className="col-span-2 col-start-4 row-start-1">
          <AccountButton />
        </li>
      </ul>
    </nav>
  );
}

function MenuLink({ href, icon, label }: { href: string; icon: "scan" | "catalog" | "genres"; label: string }) {
  const here = usePathname() === href;
  return (
    <Link href={href} aria-current={here ? "page" : undefined} className={menuItem}>
      <span className={here ? "rounded-full bg-tint px-4 py-0.5 md:bg-transparent md:p-0" : "px-4 py-0.5 md:p-0"}>
        <Icon name={icon} />
      </span>
      {label}
    </Link>
  );
}
