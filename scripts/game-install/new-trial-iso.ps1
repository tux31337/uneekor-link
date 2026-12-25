# The source directory is the newly built kit. No disk mounting or host configuration.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Kit)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Kit = (Resolve-Path -LiteralPath $Kit).Path
$iso = Join-Path (Split-Path -Parent $Kit) 'Link025Lab.iso'
$files = 'Trial.exe','Trial.sig','probe1.exe','probe1.dat','probe2.exe','probe2.dat'
$source = Get-ChildItem -LiteralPath $Kit -Force
if ((Compare-Object $source.Name $files) -or
    ($source | Where-Object { $_.PSIsContainer -or $_.Attributes -band [IO.FileAttributes]::ReparsePoint })) {
    throw 'Expected only the six trial files'
}
if (!(Get-Command tar.exe -ErrorAction SilentlyContinue)) { throw 'Windows tar.exe required' }
if (!('Link025Image' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices.ComTypes;

public static class Link025Image
{
    public static void Write(object stream, string path, int blockSize, int blocks)
    {
        var image = (IStream)stream;
        byte[] block = new byte[blockSize];
        using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
            for (int i = 0; i < blocks; i++)
            {
                image.Read(block, blockSize, IntPtr.Zero);
                output.Write(block, 0, blockSize);
            }
    }
}
'@
}
$image = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$image.FileSystemsToCreate = 3 # ISO 9660 and Joliet
$image.VolumeName = 'LINK025LAB'
$image.Root.AddTree($Kit, $false)
$result = $image.CreateResultImage()
[Link025Image]::Write($result.ImageStream,$iso,$result.BlockSize,$result.TotalBlocks)

# Verify all files from the actual image without attaching a drive.
$check = Join-Path (Split-Path -Parent $Kit) 'iso-check'
New-Item -ItemType Directory -Path $check | Out-Null
tar.exe -xf $iso -C $check
if ($LASTEXITCODE) { throw 'Cannot read trial ISO' }
$expected = Get-ChildItem -LiteralPath $Kit -File
$actual = Get-ChildItem -LiteralPath $check -File
if ($expected.Count -ne $actual.Count) { throw 'Unexpected ISO file count' }
foreach ($file in $expected) {
    $copy = Join-Path $check $file.Name
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) {
        throw "ISO mismatch $($file.Name)"
    }
}
Write-Host "Verified $($expected.Count) files in $iso SHA256 $((Get-FileHash -LiteralPath $iso).Hash)"
