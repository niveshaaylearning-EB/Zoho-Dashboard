import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Built for the Niveshaay dashboard: served at /crm-app/ by its API (apps/api/src/routes/crm.ts),
// which also forwards /crm-app/api/* to the CRM backend after its own login and CRM section check.
export default defineConfig({
  base: '/crm-app/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:5003',
        changeOrigin: true,
      },
    },
  },
})
