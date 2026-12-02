/** 本机界面偏好。预览或隐私模式禁用存储时仍允许操作。 */
export function readUiPreference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
export function writeUiPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Use in-memory state for this session. */
  }
}
