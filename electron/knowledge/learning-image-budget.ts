export const MAX_LEARNING_IMAGES = 4
// Leave room for the account/model envelope inside the managed gateway's 2 MiB limit.
export const LEARNING_BODY_BYTES = 2 * 1024 * 1024 - 1024
export function pngDataUrlBytes(size: number) {
  return 'data:image/png;base64,'.length + 4 * Math.ceil(size / 3)
}
