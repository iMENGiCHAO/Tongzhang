export {}

declare module 'vue' {
  interface GlobalDirectives {
    /** Element Plus 的 v-loading 指令(A18:strict 覆盖全部 views 后必须显式声明) */
    vLoading: typeof import('element-plus/es/components/loading/src/directive')['default']
  }
}
