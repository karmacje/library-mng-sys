"use client";

import {
  type AuthError,
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
  type SupabaseClientOptions,
} from "@supabase/supabase-js";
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
const storedOwner = () => ownerIn(localStorage.getItem(SESSION_KEY));

function ownerIn(stored: string | null): State | null {
  try {
    const userId = JSON.parse(stored ?? "null")?.user?.id;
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
/** The token of an account while the backend is asked whether it is the owner. */
let unconfirmed: string | null = null;
/** Tells the other tabs of this browser who signed out. Supabase's own event does not say why a session ended. */
let signOuts: BroadcastChannel | null = null;

const client = (auth: SupabaseClientOptions<"public">["auth"]) =>
  createClient(SUPABASE_URL!, SUPABASE_KEY!, {
    auth: { detectSessionInUrl: false, ...auth },
    // Supabase has no time limit of its own.
    global: { fetch: (input, init) => fetch(input, { signal: AbortSignal.timeout(30_000), ...init }) },
  });

/** Runs once, in the browser only. */
function start() {
  if (started) return;
  started = true;
  signOuts = new BroadcastChannel("lkks-sign-out");
  signOuts.onmessage = ({ data }) => {
    // Not read from `localStorage`: the message can be here before the change is.
    if (data === state.userId) set({ mode: "none", userId: null });
  };
  // Another tab signed in. This event comes when the session can be read here.
  window.addEventListener("storage", ({ key, newValue }) => {
    const owner = key === SESSION_KEY && ownerIn(newValue);
    if (owner) become(owner);
  });
  if (!canSignIn) return set(withoutSession());
  // Known at once: without a connection Supabase tries for half a minute to renew an old token.
  const owner = storedOwner();
  if (owner) become(owner);
  supabase = client({ storageKey: SESSION_KEY });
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

/** While an account is being confirmed its token must be sent, also by a browser that is in demo. */
export const getMode = (): Mode => (unconfirmed ? "owner" : state.mode);

/** The owner's access token, renewed when it is about to expire. Null: signed out. */
export async function getToken(): Promise<string | null> {
  if (unconfirmed) return unconfirmed;
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  return tokenOf(data.session, error);
}

/** Asks for a new access token. Null: the session has ended. */
export async function refreshToken(): Promise<string | null> {
  if (!supabase || unconfirmed) return null;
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
 * wrong, nothing has changed and the error is thrown: an `AuthError` of Supabase, or that of `confirm`.
 * Returns false when the page belonged to someone else. It is then shown anew for the new account, so nothing
 * that was started on it may be repeated.
 */
export async function signIn(email: string, password: string, confirm: () => Promise<unknown>): Promise<boolean> {
  if (!supabase) throw new ApiError("not_configured");
  // A client that stores nothing: the other tabs, and this one after a reload, see a confirmed owner only.
  const checker = client({ storageKey: `${SESSION_KEY}-check`, persistSession: false, autoRefreshToken: false });
  const { data, error } = await checker.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const { session, user } = data;
  unconfirmed = session.access_token;
  try {
    await confirm();
  } catch (reason) {
    endOnServer(session.access_token);
    throw reason;
  } finally {
    unconfirmed = null;
  }
  // Supabase reads the stored session each time, so this is all it needs. The other tabs notice it too.
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  const before = state;
  become({ mode: "owner", userId: user.id });
  return before.mode === "none" || before.userId === user.id;
}

/**
 * **Sign out**, or **Leave demo**. The drafts are deleted by the caller, before this. Not with `auth.signOut`:
 * without a connection that first tries for half a minute to renew an old token.
 */
export function signOut() {
  const { userId } = state;
  let token;
  try {
    token = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null")?.access_token;
  } catch {
    // Damaged: nothing to end on the server.
  }
  // A renewal that is under way is dropped by Supabase when the session is gone.
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(DEMO_KEY);
  set(withoutSession());
  signOuts?.postMessage(userId);
  if (typeof token === "string") endOnServer(token);
}

/** Only if the server can be reached. This device is signed out either way. */
const endOnServer = (token: string) => void supabase?.auth.admin.signOut(token, "local").catch(() => {});
