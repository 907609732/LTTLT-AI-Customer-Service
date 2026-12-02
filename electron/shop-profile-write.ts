import type { ModelProfile } from '../src/shared/contracts/backend'

interface Bindings {
  revision: number
  profiles: ModelProfile[]
  bindings: Record<string, string>
}

export function guardedProfileValues(
  state: Bindings,
  owner: string,
  input: Record<string, unknown>,
) {
  const { bindingRevision, ...values } = input
  const profile = state.profiles.find((item) => item.id === values.id)
  if (
    bindingRevision !== state.revision ||
    !profile ||
    state.bindings[owner] !== profile.id ||
    Object.values(state.bindings).filter((id) => id === profile.id).length !== 1 ||
    profile.name !== '店铺助手-' + owner ||
    values.name !== profile.name
  )
    throw Error('本店模型规则绑定已更新，请重新载入后核对')
  return values
}
