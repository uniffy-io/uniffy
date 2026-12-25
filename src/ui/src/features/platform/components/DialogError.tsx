/** Why the server refused what a dialog asked for, inside the dialog so the form stays filled in. */
export function DialogError({ message, testId }: { message: string | null; testId?: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="rounded-md border border-red-500/40 bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300"
      data-testid={testId}
    >
      {message}
    </div>
  );
}
