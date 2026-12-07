// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'
import eslintConfigPrettier from 'eslint-config-prettier/flat'

// oxfmt formats (`pnpm format`); eslint-config-prettier turns off the layout rules that would
// fight its output.
export default withNuxt([eslintConfigPrettier])
