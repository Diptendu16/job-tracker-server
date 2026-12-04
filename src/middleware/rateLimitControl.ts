// Tests switch limiting off so they can register many users from one IP;
// the rate-limit tests switch it back on. In normal runs it is always on.
export const rateLimitControl = { enabled: true };
