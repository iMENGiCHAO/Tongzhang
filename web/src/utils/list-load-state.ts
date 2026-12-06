/**
 * 列表空态判定(A21)
 *
 * 旧版列表接口 500 时 catch 吞掉错误,页面只剩空数组,
 * 于是「接口挂了」被渲染成「暂无数据 / 共 0 条」的业务空态,用户无从察觉。
 * 这里把「加载中 / 出错 / 真空 / 有数据」四种状态显式区分出来。
 */

export type ListLoadState = 'loading' | 'error' | 'empty' | 'data'

export interface ListLoadInput {
  loading: boolean
  /** 错误信息,非空即视为出错 */
  error: string | null
  /** 当前列表条数 */
  count: number
}

export function resolveListState(input: ListLoadInput): ListLoadState {
  if (input.loading) return 'loading'
  if (input.error) return 'error'
  return input.count > 0 ? 'data' : 'empty'
}
