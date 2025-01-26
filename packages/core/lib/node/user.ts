// Set User ID in the Context
export const setUserId = (userId: string): void => {
  // const context = getContext();
  // context.userId = userId;
};

// Get User ID from the Context
export const getUserId = (): string => {
  // const context = getContext();
  // return context.userId || "";
  return "";
};

// Identify a User (Alias for setUserId)
export const identify = (userId: string): void => {
  // setUserId(userId);
};

// Generate a UUID
export const generateUUID = (): string => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0,
      v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

// Get or Generate Visitor ID in the Context
export const getVisitorId = (): string => {
  // const context = getContext();
  // if (!context.visitorId) {
  //   context.visitorId = generateUUID();
  // }
  // return context.visitorId;
  return "";
};

// Add a breadcrumb to the context
export const addBreadcrumb = (breadcrumb: string): void => {
  // const context = getContext();
  // if (!context.breadcrumbs) {
  //   context.breadcrumbs = [];
  // }
  // context.breadcrumbs.push(breadcrumb);
};

// Retrieve breadcrumbs from the context
export const getBreadcrumbs = (): string[] => {
  // const context = getContext();
  // return context.breadcrumbs || [];
  return [];
};

export const clearBreadcrumbs = (): void => {
  // const context = getContext();
  // context.breadcrumbs = [];
};
