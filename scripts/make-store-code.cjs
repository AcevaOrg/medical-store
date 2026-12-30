// Makes the store code for one client: node scripts/make-store-code.cjs <project-url> <public-anon-key>
// Give the printed code to the shop; they paste it once when the app first starts.
// The key is the project's PUBLIC (anon / publishable) key, never the service-role key.
const [url, key] = process.argv.slice(2);
if (!url || !key) {
  console.error('Usage: node scripts/make-store-code.cjs <project-url> <public-anon-key>');
  process.exit(1);
}
if (/service_role/i.test(key) || /^sb_secret_/i.test(key)) {
  console.error('That looks like a secret key. Use the public (anon / publishable) key.');
  process.exit(1);
}
try {
  const parts = key.split('.');
  if (parts.length === 3 && JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8')).role === 'service_role') {
    console.error('That is the service-role key (it can read everything). Use the public anon key.');
    process.exit(1);
  }
} catch {
  /* not a JWT-style key: fine */
}
const b64 = Buffer.from(JSON.stringify({ u: url.trim().replace(/\/+$/, ''), k: key.trim() }), 'utf8')
  .toString('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '');
console.log('MSP1-' + b64);
