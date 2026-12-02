import { defineConfig } from 'vitest/config'

const reportDirectory = process.env.AGENT_UNIT_COVERAGE_DIR

export default defineConfig({
  test: {
    include: ['apps/**/test/**/*.test.ts', 'packages/**/test/**/*.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 20_000,
    coverage: {
      include: [reportDirectory ? 'apps/agent-server/src/**/*.ts' : 'apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.ts'],
      reportsDirectory: reportDirectory ?? 'coverage',
      reporter: reportDirectory ? ['json'] : ['text-summary', 'html'],
    },
  },
})
