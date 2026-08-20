import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const WINDOWS_ACL_CHECK = String.raw`
$ErrorActionPreference = 'Stop'
$safeSids = @(
  [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
  'S-1-5-18',
  'S-1-5-32-544'
)
$readMask = [int64][System.Security.AccessControl.FileSystemRights]::Read
$acl = [System.Security.AccessControl.FileSecurity]::new(
  $env:OMP_CONFIG_ACL_PATH, [System.Security.AccessControl.AccessControlSections]::Access
)
$unsafe = $acl.Access | Where-Object {
  if ($_.AccessControlType -ne 'Allow') { return $false }
  $sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
  return $safeSids -notcontains $sid -and (([int64]$_.FileSystemRights -band $readMask) -ne 0)
}
if ($null -eq $unsafe) { [Console]::Out.Write('safe') } else { [Console]::Out.Write('unsafe') }
`;

async function hasUnsafeWindowsAcl(path: string): Promise<boolean> {
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_ACL_CHECK,
  ], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, OMP_CONFIG_ACL_PATH: path },
  });
  const result = stdout.trim();
  if (result !== "safe" && result !== "unsafe") {
    throw new Error("Unable to verify Windows ACL for the configuration file");
  }
  return result === "unsafe";
}

export async function assertSecureConfigFile(path: string): Promise<void> {
  let file;
  try {
    file = await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!file.isFile()) throw new Error("Configuration path must be a regular file");
  const unsafe = process.platform === "win32"
    ? await hasUnsafeWindowsAcl(path)
    : (file.mode & 0o077) !== 0;
  if (unsafe) {
    throw new Error("Configuration file permissions are unsafe; restrict access to the service account");
  }
}
