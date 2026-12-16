/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as semver from 'semver'

export const minHooksServerVersion = '1.16.0'

export function serverSupportsHooks(serverVersion: string | undefined): boolean {
    const version = semver.coerce(serverVersion)
    return version !== null && semver.gte(version, minHooksServerVersion)
}
