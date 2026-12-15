import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

/**
 * Content security policy for the built app only (the dev server needs inline scripts).
 * Nothing but the app's own files may run, and it may talk only to its own Supabase project.
 */
function contentSecurityPolicy(supabaseUrl: string | undefined): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml(html) {
      // The database address is only known at run time (the store code entered at first run), so
      // any Supabase project is allowed, plus a custom address if one was built in.
      let connect = "https://*.supabase.co wss://*.supabase.co";
      try {
        if (supabaseUrl && !/\.supabase\.co$/.test(new URL(supabaseUrl).hostname)) {
          const u = new URL(supabaseUrl);
          connect += ` ${u.origin} ${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`;
        }
      } catch {
        /* keep the default */
      }
      const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        `connect-src 'self' ${connect}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
      ].join("; ");
      return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  // Relative asset paths so the built app also loads from file:// inside Electron.
  base: "./",
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react(), contentSecurityPolicy(loadEnv(mode, process.cwd(), "").VITE_SUPABASE_URL)],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
