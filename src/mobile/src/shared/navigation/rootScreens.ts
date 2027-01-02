/** Screens outside of the session, or that cover the whole window with their own design. */
export const BARE_SCREENS = ["auth", "accept-invite", "enroll-mfa", "select-org"] as const;

/**
 * Screens for one task that ends with Create, Save, Done or Delete, and their titles. They come up over
 * the bottom bar. Every other screen of a signed in person is a page of a tab.
 */
export const TASK_SCREENS: Readonly<Record<string, string>> = {
  "notes/edit": "Note",
  "calendar/create": "New event",
  "calendar/description": "Description",
  "chat/create": "New channel",
  "projects/create": "New project",
  "projects/task/create": "New task",
  "projects/task/description": "Description",
  "create-organization": "New organization",
  "you/delete-account": "Delete account",
};
