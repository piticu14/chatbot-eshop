import { organizationClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

/** Sign-in goes to `/api/auth` on this origin; the dev server and the proxy pass it to the API. */
export const authClient = createAuthClient({
  baseURL: window.location.origin,
  plugins: [organizationClient()],
});
