export function appVersionLabel(version: string, packaged: boolean, testBuild: boolean) {
  let channel = '源码运行'
  if (packaged) {
    // A SemVer prerelease precedes any +build metadata, which may itself contain hyphens.
    const prerelease = /^\d+\.\d+\.\d+-/.test(version)
    channel = testBuild || prerelease ? '测试版' : '正式版'
  }
  return `${channel} v${version}`
}
