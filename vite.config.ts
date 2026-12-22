import { defineConfig, type Plugin } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

/** The published page may only talk to itself and to Anthropic, so a key typed into it can't leak elsewhere. */
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    injectTo: 'head-prepend',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: [
        "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self'",
        "img-src 'self' data:", "media-src 'self' blob: mediastream:", "connect-src 'self' https://api.anthropic.com",
        "base-uri 'none'", "form-action 'none'",
      ].join('; '),
    },
  }],
};

// Phones only allow camera access over HTTPS, so the dev server uses a
// self-signed certificate. Relative base keeps the build hostable anywhere.
export default defineConfig({ base: './', plugins: [basicSsl(), contentSecurityPolicy] });
