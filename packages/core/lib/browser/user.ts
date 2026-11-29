import { getRememberVisitor, hasStarted } from "@catch.dev/globals";

// Who an event is about: an anonymous id for the browser, and the id the app
// gave for its signed-in user.
//
// Both are kept under keys that are this SDK's own. They used to be `vid` and
// `userId`, names an app may well use itself: the app's own `userId` was read
// and sent with every event, and identify() overwrote it. (Those two keys are
// left alone now, whoever wrote them: they may be the app's.)
const VISITOR_KEY = "catchdev.visitorId";
const USER_KEY = "catchdev.userId";

// What this page itself set or generated (never what it only read from an
// earlier visit), and which of those values storage does not hold. Storage is
// the one copy while it works, so that tabs agree: signing out in one forgets
// the user in all of them. The page's own copy is what is used when storage is
// missing or refuses (private browsing, blocked site data, a sandboxed frame),
// when the app asked for nothing to be stored, and before init() has said
// which of those it is.
const page: Record<string, string> = {};
const unsaved = new Set<string>();

// This build also runs where there is no page (a React app rendered on a
// server). A server handles many people at once, so there it keeps no visitor
// and no user: one kept in memory would end up on everyone's events.
const inPage = (): boolean => typeof window !== "undefined";

const mayStore = (): boolean => hasStarted() && getRememberVisitor();

/** Put a value in storage, and say whether storage really kept it. */
function store(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    // Some browsers accept the write and keep nothing.
    return window.localStorage.getItem(key) === value;
  } catch {
    return false;
  }
}

function read(key: string): string {
  if (!inPage()) return "";
  if (mayStore()) {
    try {
      const stored = window.localStorage.getItem(key);
      if (stored !== null) {
        if (key === USER_KEY && unsaved.has(key) && page[key]) {
          // The app named the user on this page before the id could be stored
          // (before init(), or while remembering was off). That is newer than
          // what an earlier visit left behind: a different person may have
          // signed in since.
          const held = page[key];
          if (store(key, held)) unsaved.delete(key);
          return held;
        }
        // Otherwise storage wins. If it differs from what this page holds,
        // another tab has changed it since (or, for the visitor, this browser
        // was already known), and the page's copy is out of date.
        if (page[key] !== stored) delete page[key];
        unsaved.delete(key);
        return stored;
      }
      const held = page[key];
      if (!held) return "";
      if (unsaved.has(key)) {
        // Held by the page until now: set before init(), or while remembering
        // was off (the visitor has since agreed to it, say).
        if (store(key, held)) unsaved.delete(key);
        return held;
      }
      // It was in storage and is gone: another tab removed it (the user signed
      // out there).
      delete page[key];
      return "";
    } catch {
      // Storage can't be read: the page's own copy.
    }
  }
  return page[key] ?? "";
}

function write(key: string, value: string): void {
  if (!inPage()) return;
  page[key] = value;
  if (mayStore() && store(key, value)) unsaved.delete(key);
  else unsaved.add(key);
}

function remove(key: string): void {
  delete page[key];
  unsaved.delete(key);
  if (!inPage()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing was stored.
  }
}

/**
 * Remove what is in storage under this SDK's keys. Called when the app turns
 * `rememberVisitor` off: "store nothing" includes not leaving ids behind. What
 * this page itself set is kept, for the page only.
 */
export const forgetStoredIds = (): void => {
  if (!inPage()) return;
  for (const key of [VISITOR_KEY, USER_KEY]) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Nothing was stored.
    }
    if (page[key]) unsaved.add(key);
  }
};

export const getUserId = (): string => read(USER_KEY);

/** Remember the app's id for the signed-in user. An empty id forgets it. */
export const setUserId = (id: string): void => {
  if (id) write(USER_KEY, id);
  else remove(USER_KEY);
};

export const identify = setUserId;

export const generateUUID = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
};

/**
 * The anonymous id for this browser. Kept across visits unless the app turned
 * that off (`rememberVisitor: false`), in which case it lasts for this page.
 */
export const getVisitorId = (): string => {
  if (!inPage()) return "";
  let id = read(VISITOR_KEY);
  if (!id) {
    id = generateUUID();
    write(VISITOR_KEY, id);
  }
  return id;
};
