/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

// This module must not import `vscode`: it is also used by the SageMaker detached server.

/**
 * Allowed characters for an SSH hostname built by the Toolkit. The hostname is expanded unescaped into the
 * ProxyCommand (`%h` / `%n`), which Win32-OpenSSH runs through `cmd.exe /c`, so anything outside this set could
 * run as a command.
 */
const sshHostnamePattern = /^[A-Za-z0-9._-]{1,1024}$/

/** True if `value` is safe to use as the SSH hostname. */
export function isSafeSshHostname(value: string): boolean {
    return sshHostnamePattern.test(value)
}
