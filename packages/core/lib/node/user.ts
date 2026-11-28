// On a server there is no single visitor or signed-in user for the process, so
// neither is kept here. A request's user is passed with the event itself (see
// the Express handler, which sends it in the event's meta).
export const setUserId = (_id: string): void => {};
export const getUserId = (): string => "";
export const identify = setUserId;
export const getVisitorId = (): string => "";
export const forgetStoredIds = (): void => {};
