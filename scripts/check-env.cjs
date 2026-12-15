// Runs before `npm run dist`. A packaged app asks for a store code on its first start (see
// scripts/make-store-code.cjs), so one installer can serve every client. If a database address is
// built in (.env), that one is used when no store code has been entered. Demo mode exists only in
// development builds, so an installer can never start with the well-known demo logins.
const path = require('path');

(async () => {
  const { loadEnv } = await import('vite');
  const env = loadEnv('production', path.join(__dirname, '..'), 'VITE_');
  const built = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'].every((k) => env[k] && !/your[_-]/i.test(env[k]));
  console.log(
    built
      ? '\nA database address is built into this installer (it is used when no store code is entered).\n'
      : '\nNo database address is built in: the app asks for a store code on its first start.\n'
  );
})();
