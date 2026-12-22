import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Phones only allow camera access over HTTPS, so the dev server uses a
// self-signed certificate. Relative base keeps the build hostable anywhere.
export default defineConfig({ base: './', plugins: [basicSsl()] });
