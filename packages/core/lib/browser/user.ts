export let userId = localStorage.getItem("userId");

// User ID Methods
export const getUserId = async (): Promise<string> => {
  return userId || "";
};

export const setUserId = async (u: string): Promise<void> => {
  userId = u;
  localStorage.setItem("userId", u);
};

export const identify = setUserId;

// Visitor ID Methods
export const generateUUID = (): string => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0,
      v = c == "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const getVisitorId = async (): Promise<string> => {
  const key = "vid";
  let vid = localStorage.getItem(key);
  if (!vid) {
    vid = generateUUID();
    localStorage.setItem(key, vid);
  }
  return vid;
};

// Breadcrumb Trail
let breadcrumbs: string[] = [];

// Add a breadcrumb to the trail
export const addBreadcrumb = (breadcrumb: string): void => {
  breadcrumbs.push(breadcrumb);
  // Optional: Persist breadcrumbs in localStorage (if needed for debugging)
  localStorage.setItem("breadcrumbs", JSON.stringify(breadcrumbs));
};

// Get the current breadcrumb trail
export const getBreadcrumbs = (): string[] => {
  // Optional: Load breadcrumbs from localStorage if needed
  const storedBreadcrumbs = localStorage.getItem("breadcrumbs");
  if (storedBreadcrumbs) {
    breadcrumbs = JSON.parse(storedBreadcrumbs);
  }
  return breadcrumbs;
};

// Clear all breadcrumbs
export const clearBreadcrumbs = (): void => {
  breadcrumbs = [];
  localStorage.removeItem("breadcrumbs");
};

// Attach methods to `window` for debugging
(window as any).identify = identify;
(window as any).setUserId = setUserId;
(window as any).getUserId = getUserId;
(window as any).getVisitorId = getVisitorId;
(window as any).addBreadcrumb = addBreadcrumb;
(window as any).getBreadcrumbs = getBreadcrumbs;
(window as any).clearBreadcrumbs = clearBreadcrumbs;
