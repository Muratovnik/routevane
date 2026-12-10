// A real browser needs real geometry. A control whose size is a design token
// measures zero without these, and a zero-sized control can be neither seen
// nor clicked. The Nuxt UI bridge stylesheet is deliberately absent: it pulls
// in the library build, and this suite replaces those components with the
// behavioral doubles below.
import '@/assets/styles/tokens.css'
import '@/assets/styles/global.css'

import { config } from 'vitest-browser-vue'
import { nuxtUIDoubles } from './support/nuxt-ui-doubles'

// Vitest can reuse a browser context for successive files. Storage belongs to
// each fixture, so a locale chosen by one file must not turn the next file's
// first visit into a returning visit. Cases within a file can still test reloads.
window.localStorage.clear()
window.sessionStorage.clear()

Object.assign(config.global.components, nuxtUIDoubles)
