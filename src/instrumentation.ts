/** Runs once when the Next.js server starts: starts the background sheet checker (Node runtime only). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startScheduler } = await import('./server/scheduler');
    startScheduler();
  }
}
