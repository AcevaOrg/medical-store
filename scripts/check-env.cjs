// Runs before `npm run dist`. Without the Supabase settings the app starts in demo mode with
// well-known logins, which must never be what a customer receives.
const path = require('path');

(async () => {
  const { loadEnv } = await import('vite');
  const env = loadEnv('production', path.join(__dirname, '..'), 'VITE_');
  const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'].filter(
    (key) => !env[key] || /your[_-]/i.test(env[key])
  );
  if (missing.length > 0) {
    console.error(`\nCannot build the installer: set ${missing.join(' and ')} in the .env file (see .env.example).\n`);
    process.exit(1);
  }
})();
