export const getUserId = async (): Promise<string> => {
  return "";
};

export const setUserId = async (userID: string): Promise<void> => {};

export let userId = localStorage.getItem("userId");
export const identify = (u: string) => {
  userId = u;
  localStorage.setItem("userId", u);
};
(window as any).identify = identify;

// For generating and storing visitor ID. This is needed to track unique visitors.

export const generateUUID = () => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0,
      v = c == "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const getVisitorId = () => {
  const key = "vid";
  let vid = localStorage.getItem(key);
  if (!vid) {
    vid = generateUUID();
    localStorage.setItem(key, vid);
  }
  return vid;
};
