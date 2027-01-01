"use client";

import { type AuthError, createClient, isAuthRetryableFetchError, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useSyncExternalStore } from "react";

import { ApiError } from "@/lib/errors";

/** Who uses the app. One store for the whole page, so that screens and `lib/api.ts` always agree. */
export type Mode = "owner" | "demo" | "none" | "loading";
type State = { mode: Mode; userId: string | null };

/** `demo` in `localStorage` while this browser is in demo. */
export const DEMO_KEY = "lkks-mode";
/** Where Supabase keeps the session in `localStorage`. */
export const SESSION_KEY = "lkks-session";

const LOADING: State = { mode: "loading", userId: null };
let state = LOADING;
const listeners = new Set<() => void>();

function set(next: State) {
  if (next.mode === state.mode && next.userId === state.userId) return;
  state = next;
  for (const listener of listeners) listener();
}

const withoutSession = (): State => ({
  mode: localStorage.getItem(DEMO_KEY) === "demo" ? "demo" : "none",
  userId: null,
});

/** The session that Supabase left in the browser, even if its token is too old by now. */
function storedOwner(): State | null {
  try {
    const userId = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null")?.user?.id;
    return typeof userId === "string" ? { mode: "owner", userId } : null;
  } catch {
    return null;
  }
}

/** Ends demo too: otherwise this browser would fall back to it, without a word, once the session ends. */
function become(owner: State) {
  localStorage.removeItem(DEMO_KEY);
  set(owner);
}

/** Null without the two Supabase variables: then only the demo works. */
export let supabase: SupabaseClient | null = null;
let started = false;

/** Runs once, in the browser only. */
function start() {
  if (started) return;
  started = true;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return set(withoutSession());
  // Known at once: without a connection Supabase tries for half a minute to renew an old token.
  const owner = storedOwner();
  if (owner) become(owner);
  supabase = createClient(url, key, { auth: { storageKey: SESSION_KEY, detectSessionInUrl: false } });
  supabase.auth.onAuthStateChange((event, session: Session | null) => {
    if (session) become({ mode: "owner", userId: session.user.id });
    else if (event === "INITIAL_SESSION") set(storedOwner() ?? withoutSession());
    // A session that ends by itself keeps the page and its batch: requests then ask to sign in.
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => void listeners.delete(listener);
}

const useSession = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => LOADING,
  );

export const useMode = (): Mode => useSession().mode;

/** The key of this person's drafts: `owner:<user id>`, `demo`, or null. */
export function useOwnerKey(): string | null {
  const { mode, userId } = useSession();
  return mode === "owner" ? `owner:${userId}` : mode === "demo" ? "demo" : null;
}

export const getMode = (): Mode => state.mode;

/** The owner's access token, renewed when it is about to expire. Null: signed out. */
export async function getToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  return tokenOf(data.session, error);
}

/** Asks for a new access token. Null: the session has ended. */
export async function refreshToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.refreshSession();
  return tokenOf(data.session, error);
}

function tokenOf(session: Session | null, error: AuthError | null) {
  if (!session && isAuthRetryableFetchError(error)) throw new ApiError("offline");
  return session?.access_token ?? null;
}

/** **Try demo**. Remembered in this browser. Does nothing while an owner's session is stored. */
export function startDemo() {
  if (storedOwner()) return;
  localStorage.setItem(DEMO_KEY, "demo");
  set(withoutSession());
}
