/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { ChangeSetHookInfo, ValidationDetail } from '../stacks/actions/stackActionRequestType'

export function changeSetHooksToValidationDetails(hooks?: ChangeSetHookInfo[]): ValidationDetail[] {
    return (hooks ?? []).map((hook) => ({
        ValidationName: hook.typeName,
        LogicalId: hook.targetName,
        Severity: hook.failureMode === 'FAIL' ? 'ERROR' : 'INFO',
        Message: formatChangeSetHookMessage(hook),
    }))
}

function formatChangeSetHookMessage(hook: ChangeSetHookInfo): string {
    const point = hook.invocationPoint ? ` at ${hook.invocationPoint}` : ''
    const outcome = hook.failureMode === 'FAIL' ? 'blocks the change set on failure' : 'warns on failure'
    return `Hook ${hook.typeName}${point} ${outcome}`
}
