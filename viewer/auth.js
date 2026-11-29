// Accounts (Supabase Auth) and saving where each user left off.
// Needs lib/supabase.js loaded first (it defines the global `supabase`).
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const authEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
export const sb = authEnabled ? supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

export async function currentUser() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user ?? null;
}

// On the map page: send signed-out visitors to the login page, remembering where they were going.
export async function requireUser() {
  if (!authEnabled) return null;
  const user = await currentUser();
  if (!user) {
    const next = location.hash ? `?next=${encodeURIComponent(location.hash)}` : "";
    location.replace(`login.html${next}`);
    await new Promise(() => {});  // stop here while the browser navigates
  }
  return user;
}

// Log out, first saving where the user is (the place on the map, plus the 3D view state).
export async function logOut(user, path, place) {
  clearTimeout(timer);
  if (sb && user && path) {
    pending = { path, place };
    await flush(user);
  }
  if (sb) await sb.auth.signOut();
  location.replace("login.html");
}

// Where to go after logging in: the page the visitor asked for, else the map.
export function nextUrl() {
  const next = new URLSearchParams(location.search).get("next") || "";
  return "index.html" + (next.startsWith("#/") ? next : "");
}

// Activity is kept on the account itself (user metadata), so it follows the user to any device:
//   last_path   the place they were looking at (e.g. "#/ON/toronto/annex")
//   last_place  its name, last_seen  when
//   recent      the last 10 distinct places visited
//   last_3d     the 3D view if one was open: { path, mode: "overview" | "walk", ... position }
const RECENT = 10;
let pending = null, timer = null, pendingUser = null, lastSaved = null;
let extraState = () => ({});
// The map page registers a function returning extra state to save with each place (the 3D view).
export function setExtraState(fn) { extraState = fn; }

export function saveActivity(user, path, place) {
  if (!sb || !user) return;
  pending = { path, place };
  pendingUser = user;
  clearTimeout(timer);
  timer = setTimeout(flush, 1500, user);  // one save per pause, not one per click
}
async function flush(user) {
  if (!pending) return;
  const { path, place } = pending;
  pending = null;
  lastSaved = { path, place };
  const meta = user.user_metadata || {};
  const now = new Date().toISOString();
  const recent = [{ path, place, at: now }, ...(meta.recent || []).filter((r) => r.path !== path)].slice(0, RECENT);
  const { data, error } = await sb.auth.updateUser({
    data: { path_v: 3, last_path: path, last_place: place, last_seen: now, recent, last_3d: null, ...extraState() } });
  if (error) console.warn("Couldn't save activity:", error.message);
  else Object.assign(user, data.user);
}
// Leaving the page (closing the tab, switching apps on a phone): save right away, including the
// current 3D position even if the place itself hasn't changed since the last save.
function saveNow() {
  if (!pendingUser) return;
  clearTimeout(timer);
  pending = pending || lastSaved;
  flush(pendingUser);
}
addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });

// Home and work (My places), kept on the account so they follow the user to any device.
export async function saveMyPlaces(user, places) {
  if (!sb || !user) return;
  const { data, error } = await sb.auth.updateUser({ data: { my_places: places } });
  if (error) console.warn("Couldn't save my places:", error.message);
  else Object.assign(user, data.user);
}
