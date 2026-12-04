export type ThemeName = 'light' | 'dark'

const STORAGE_KEY = 'fm_theme'

export function prefersDarkTheme(): boolean {
  let saved: string | null = null
  try { saved = localStorage.getItem(STORAGE_KEY) } catch { /* 存储不可用时跟随系统 */ }
  if (saved === 'dark') return true
  if (saved === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function applyTheme(dark: boolean): void {
  document.documentElement.classList.toggle('dark', dark)
  try { localStorage.setItem(STORAGE_KEY, dark ? 'dark' : 'light') } catch { /* 主题仍对当前页面生效 */ }
  window.dispatchEvent(new CustomEvent('fm:theme-changed', { detail: { dark } }))
}
