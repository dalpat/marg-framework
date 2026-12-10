import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { marg } from 'marg/vite'
import { defineConfig } from 'vite'

// marg(): the page is resources/views/app.html; `marg build` writes to public/build/.
export default defineConfig({
  plugins: [marg(), react(), tailwindcss()],
})
