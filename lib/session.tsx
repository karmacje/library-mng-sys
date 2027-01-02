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

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
/** False without the two Supabase variables: then only the demo works. */
export const canSignIn = !!SUPABASE_URL && !!SUPABASE_KEY;

/** Null when `canSignIn` is false. */
export let supabase: SupabaseClient | null = null;
let started = false;
/** A sign-in is under way: first the password, then the backend confirms that the account is the owner. */
let signingIn: "password" | "confirm" | null = null;
/** Tells the other tabs of this browser who signed out: Supabase's own event does not say why it was sent. */
let signOuts: BroadcastChannel | null = null;

/** Runs once, in the browser only. */
function start() {
  if (started) return;
  started = true;
  signOuts = new BroadcastChannel("lkks-sign-out");
  signOuts.onmessage = ({ data }) => {
    if (data === state.userId) set(withoutSession());
  };
  if (!SUPABASE_URL || !SUPABASE_KEY) return set(withoutSession());
  // Known at once: without a connection Supabase tries for half a minute to renew an old token.
  const owner = storedOwner();
  if (owner) become(owner);
  supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { storageKey: SESSION_KEY, detectSessionInUrl: false },
    // Supabase has no time limit of its own.
    global: { fetch: (input, init) => fetch(input, { signal: AbortSignal.timeout(30_000), ...init }) },
  });
  supabase.auth.onAuthStateChange((event, session: Session | null) => {
    if (signingIn) return; // `signIn` decides.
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

/** While an account is being confirmed its token must be sent, also by a browser that is in demo. */
export const getMode = (): Mode => (signingIn === "confirm" ? "owner" : state.mode);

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

/**
 * Signs in. `confirm` asks the backend whether the account is the owner. If it throws, or the password is
 * wrong, nobody is signed in and the error is thrown: an `AuthError` of Supabase, or that of `confirm`.
 * Returns false when the page belonged to someone else. It is then shown anew for the new account, so nothing
 * that was started on it may be repeated.
 */
export async function signIn(email: string, password: string, confirm: () => Promise<unknown>): Promise<boolean> {
  if (!supabase) throw new ApiError("not_configured");
  signingIn = "password";
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    signingIn = "confirm";
    try {
      await confirm();
    } catch (reason) {
      dropSession();
      throw reason;
    }
    const before = state;
    become({ mode: "owner", userId: data.user.id });
    return before.mode === "none" || before.userId === data.user.id;
  } finally {
    signingIn = null;
  }
}

/** **Sign out**, or **Leave demo**. Works without a connection. The drafts are deleted by the caller, before this. */
export function signOut() {
  const { userId } = state;
  dropSession();
  localStorage.removeItem(DEMO_KEY);
  set(withoutSession());
  signOuts?.postMessage(userId);
}

/**
 * Ends the session on this device. Not with `auth.signOut`: without a connection that first tries for half a
 * minute to renew an old token. Supabase reads the stored session each time, and drops a renewal that ends
 * after the session was removed.
 */
function dropSession() {
  let token;
  try {
    token = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null")?.access_token;
  } catch {
    // Damaged: nothing to end on the server.
  }
  localStorage.removeItem(SESSION_KEY);
  // The server is told when it can be reached. This device is signed out either way.
  if (typeof token === "string") void supabase?.auth.admin.signOut(token, "local").catch(() => {});
}
