$ErrorActionPreference = 'Stop'

function Remove-LingtuDataItem([System.IO.FileSystemInfo] $Item, [string] $Root) {
    $fullPath = [System.IO.Path]::GetFullPath($Item.FullName)
    if ($fullPath -ne $Root -and -not $fullPath.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Path is outside the Lingtu data directory.'
    }

    $attributes = $Item.Attributes
    if ($attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        if ($fullPath -eq $Root) { throw 'Lingtu data directory is a link.' }
        if ($attributes -band [System.IO.FileAttributes]::Directory) {
            [System.IO.Directory]::Delete($fullPath, $false)
        } else {
            [System.IO.File]::Delete($fullPath)
        }
        return
    }

    if ($attributes -band [System.IO.FileAttributes]::Directory) {
        foreach ($child in ([System.IO.DirectoryInfo]::new($fullPath)).EnumerateFileSystemInfos()) {
            Remove-LingtuDataItem $child $Root
        }
        [System.IO.Directory]::Delete($fullPath, $false)
    } else {
        if ($attributes -band [System.IO.FileAttributes]::ReadOnly) {
            $Item.Attributes = $attributes -bxor [System.IO.FileAttributes]::ReadOnly
        }
        [System.IO.File]::Delete($fullPath)
    }
}

try {
    $appDataFolder = $env:APPDATA
    if (-not $appDataFolder -or $appDataFolder -notmatch '^[A-Za-z]:\\') {
        throw 'AppData is not an absolute local path.'
    }
    $appDataPath = [System.IO.Path]::GetFullPath($appDataFolder).TrimEnd('\')
    if ($appDataPath -eq [System.IO.Path]::GetPathRoot($appDataPath).TrimEnd('\')) {
        throw 'AppData cannot be a drive root.'
    }
    $root = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($appDataPath, 'yunduo-ui-restored'))
    if ([System.IO.Path]::GetDirectoryName($root) -ne $appDataPath -or [System.IO.Path]::GetFileName($root) -ne 'yunduo-ui-restored') {
        throw 'Unexpected Lingtu data directory.'
    }
    try {
        $item = Get-Item -LiteralPath $root -Force
    } catch [System.Management.Automation.ItemNotFoundException] {
        exit 0
    }
    if (-not $item.PSIsContainer) { throw 'Expected a Lingtu data directory.' }
    Remove-LingtuDataItem $item $root
    exit 0
} catch {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    exit 1
}
