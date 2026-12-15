import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:5328';
export default defineConfig({
  testDir: './e2e', testMatch: ['pupil-intake.spec.ts', 'pupil-review.spec.ts'], workers: 1, timeout: 60000,
  use: { baseURL, locale: 'sv-SE', reducedMotion: 'reduce' },
  projects: [390, 1280].map(width => ({ name: width === 390 ? 'telefon' : 'dator', use: { viewport: { width, height: 900 } } })),
  webServer: { command: 'npx vite --config vite.mandate-test.config.ts --port 5328', url: baseURL + '/e2e/fixtures/pupil-intake-preview.html', reuseExistingServer: false },
  outputDir: '/private/tmp/pupil-intake-tests', reporter: [['list']],
});
