import { execFile } from 'node:child_process'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  jingmaiClientStatusSchema,
  type JingmaiClientStatus,
} from '../src/shared/contracts/jingmai'

const runFile = promisify(execFile)
const executableName = 'JMWorkStation.exe'
const accountCenterName = 'JMAccountCenter.exe'
// Load the Windows PowerShell module explicitly when the app inherits PowerShell 7's module path.
const publisherCheck = `
  $ErrorActionPreference = 'Stop'
  Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
  function Test-JingmaiPublisher([string]$FilePath) {
    $signature = Get-AuthenticodeSignature -LiteralPath $FilePath
    return ($signature.Status -eq 'Valid' -and $signature.SignerCertificate -and
      $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ceq '北京京东尚科信息技术有限公司')
  }
`

/** 京麦签名检查、Cookie 桥等本机 Windows 子进程共用同一套编码与超时。 */
export async function runSystemPowerShell(script: string, env = process.env): Promise<string> {
  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await runFile(
    powershell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { env, windowsHide: true, timeout: 15000, maxBuffer: 4096 },
  )
  return stdout.trim()
}

async function hasJingmaiPublisher(executable: string): Promise<boolean> {
  try {
    const result = await runSystemPowerShell(
      publisherCheck +
        `
        if (Test-JingmaiPublisher $env:LINGTU_JINGMAI_VERIFY_PATH) { [Console]::Write('trusted') }
      `,
      // Pass the locally discovered path as data, outside script text.
      { ...process.env, LINGTU_JINGMAI_VERIFY_PATH: executable },
    )
    return result === 'trusted'
  } catch {
    throw new Error('Windows 无法完成京麦客户端签名检查，请稍后重试。')
  }
}

async function verifiedJingmaiRelativePath(
  relative: string,
  installDir: string,
  verifyPublisher: (executable: string) => Promise<boolean>,
): Promise<string> {
  const entries = await readdir(installDir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw new Error('无法读取京麦客户端安装目录，请检查本机安装。')
    },
  )
  // 京麦更新可留下多个并存的版本目录，保留根目录启动程序的优先级。
  const versions = entries
    .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+){3}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  for (const directory of [
    installDir,
    ...versions.map((version) => path.join(installDir, version)),
  ]) {
    const executable = path.join(directory, relative)
    const file = await lstat(executable).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw new Error('无法读取本机京麦客户端，请检查本机安装。')
    })
    if (!file?.isFile()) continue
    if (!(await verifyPublisher(executable)))
      throw new Error('京麦客户端签名校验失败，请检查官方客户端安装。')
    return executable
  }
  throw new Error('在系统盘 JMWorkStation 目录未找到京麦客户端，请确认京麦已经安装。')
}

/** Only the installed, JD-signed client can be launched from the shop picker. */
export async function verifiedJingmaiClientPath(
  installDir = path.join(`${process.env.SystemDrive || 'C:'}\\`, 'JMWorkStation'),
  verifyPublisher = hasJingmaiPublisher,
): Promise<string> {
  return verifiedJingmaiRelativePath(executableName, installDir, verifyPublisher)
}

/** 注入式启动需要账号中心入口；签名要求与主客户端一致。 */
export async function verifiedJingmaiAccountCenterPath(
  installDir = path.join(`${process.env.SystemDrive || 'C:'}\\`, 'JMWorkStation'),
  verifyPublisher = hasJingmaiPublisher,
): Promise<string> {
  return verifiedJingmaiRelativePath(accountCenterName, installDir, verifyPublisher)
}

// Query only limited image metadata for the current Windows session. MainModule/Path can
// be unavailable when the official client runs at a higher integrity level than Electron.
const windowQuery = String.raw`
  Add-Type -TypeDefinition @'
  using System;
  using System.Runtime.InteropServices;
  using System.Text;
  using System.Threading;

  public static class LingtuJingmaiWindows {
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int length);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool FlashWindowEx(ref TaskbarFlash flash);

    [StructLayout(LayoutKind.Sequential)]
    private struct TaskbarFlash {
      public uint Size;
      public IntPtr Window;
      public uint Flags;
      public uint Count;
      public uint Timeout;
    }

    public static string ImagePath(int pid) {
      const uint QueryLimitedInformation = 0x1000;
      var process = OpenProcess(QueryLimitedInformation, false, pid);
      if (process == IntPtr.Zero) return null;
      try {
        int length = 32767;
        var name = new StringBuilder(length);
        return QueryFullProcessImageNameW(process, 0, name, ref length) ? name.ToString() : null;
      } finally {
        CloseHandle(process);
      }
    }

    public static bool OwnsVisibleWindow(IntPtr window, int pid) {
      int owner;
      return window != IntPtr.Zero && GetWindowThreadProcessId(window, out owner) != 0
        && owner == pid && IsWindowVisible(window);
    }

    public static string Activate(IntPtr window, int pid) {
      if (!OwnsVisibleWindow(window, pid)) return "unavailable";
      const int RestoreWindow = 9;
      if (IsIconic(window)) ShowWindowAsync(window, RestoreWindow);
      if (GetForegroundWindow() != window) SetForegroundWindow(window);
      for (int attempt = 0; attempt < 10; attempt++) {
        if (!OwnsVisibleWindow(window, pid)) return "unavailable";
        if (GetForegroundWindow() == window && !IsIconic(window)) return "focused";
        Thread.Sleep(40);
      }
      if (!OwnsVisibleWindow(window, pid)) return "unavailable";
      const uint FlashTaskbar = 2;
      var flash = new TaskbarFlash {
        Size = (uint)Marshal.SizeOf(typeof(TaskbarFlash)),
        Window = window,
        Flags = FlashTaskbar,
        Count = 3,
        Timeout = 0
      };
      // Windows can reserve foreground activation for the user. The flash result
      // describes the prior active state, so only report that a cue was requested.
      FlashWindowEx(ref flash);
      return "attention-requested";
    }
  }
'@

  $installRoot = $env:SystemDrive + '\JMWorkStation\'
  $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
  function Get-JingmaiWindows([string]$Name) {
    $windows = @()
    $verified = $false
    $unverified = $false
    foreach ($process in (Get-Process -Name $Name -ErrorAction SilentlyContinue)) {
      if ($process.SessionId -ne $session) { continue }
      $image = [LingtuJingmaiWindows]::ImagePath($process.Id)
      if (!$image -or !$image.StartsWith($installRoot, [StringComparison]::OrdinalIgnoreCase) -or
          [IO.Path]::GetFileName($image) -ine ($Name + '.exe')) {
        $unverified = $true
        continue
      }
      try { $trusted = Test-JingmaiPublisher $image } catch { $trusted = $false }
      if (!$trusted) {
        $unverified = $true
        continue
      }
      $verified = $true
      $window = $process.MainWindowHandle
      if ([LingtuJingmaiWindows]::OwnsVisibleWindow($window, $process.Id)) {
        $windows += @{ Handle = $window; Id = $process.Id; Image = $image }
      }
    }
    $state = if ($windows.Count -gt 1) { 'multiple-windows' }
      elseif ($windows.Count -eq 1) { 'window-open' }
      elseif ($verified) { 'running' }
      elseif ($unverified) { 'unverified' }
      else { 'not-running' }
    return @{ State = $state; Windows = $windows }
  }
  $client = Get-JingmaiWindows 'JMWorkStation'
  $workbench = Get-JingmaiWindows 'jdm_dd_workbench'
`

const windowResult = `
  [Console]::Write((@{client=$client.State; workbench=$workbench.State; activation=$activation} | ConvertTo-Json -Compress))
`
const windowResultSchema = jingmaiClientStatusSchema.extend({
  activation: z.enum(['unavailable', 'focused', 'attention-requested']),
})

async function queryJingmaiWindows(focus: boolean) {
  const focusWindow = focus
    ? `
      if ($workbench.Windows.Count -eq 1) {
        $target = $workbench.Windows[0]
        if ([LingtuJingmaiWindows]::ImagePath($target.Id) -ieq $target.Image) {
          $activation = [LingtuJingmaiWindows]::Activate($target.Handle, $target.Id)
        }
      }
    `
    : ''
  try {
    const result = await runSystemPowerShell(
      publisherCheck + windowQuery + "$activation = 'unavailable'\n" + focusWindow + windowResult,
    )
    return windowResultSchema.parse(JSON.parse(result))
  } catch {
    throw new Error('Windows 无法核对京麦窗口，请稍后刷新。')
  }
}

export async function readJingmaiClientStatus(): Promise<JingmaiClientStatus> {
  const { client, workbench } = await queryJingmaiWindows(false)
  return { client, workbench }
}

export async function focusJingmaiWorkbench(): Promise<{
  status: JingmaiClientStatus
  focused: boolean
}> {
  const { client, workbench, activation } = await queryJingmaiWindows(true)
  if (activation !== 'unavailable') {
    return { status: { client, workbench }, focused: activation === 'focused' }
  }
  if (workbench === 'multiple-windows')
    throw new Error('检测到多个咚咚工作台，请在 Windows 任务栏中选择。')
  if (workbench === 'unverified')
    throw new Error('无法验证咚咚工作台，请在京麦中打开官方工作台后重试。')
  if (workbench !== 'window-open') throw new Error('请先在京麦登录并打开咚咚接待工作台。')
  throw new Error('咚咚接待窗口状态已变化，请刷新后重试。')
}
