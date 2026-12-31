/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import { changeSetHooksToValidationDetails } from '../../../../awsService/cloudformation/hooks/changeSetHooks'

describe('changeSetHooksToValidationDetails', () => {
    it('returns an empty array when there are no hooks', () => {
        assert.deepStrictEqual(changeSetHooksToValidationDetails(undefined), [])
        assert.deepStrictEqual(changeSetHooksToValidationDetails([]), [])
    })

    it('maps a FAIL-mode hook to an ERROR detail anchored to its target', () => {
        const details = changeSetHooksToValidationDetails([
            {
                typeName: 'Private::Guard::S3',
                invocationPoint: 'PRE_PROVISION',
                failureMode: 'FAIL',
                targetName: 'MyBucket',
                targetType: 'RESOURCE',
            },
        ])
        assert.strictEqual(details.length, 1)
        assert.strictEqual(details[0].Severity, 'ERROR')
        assert.strictEqual(details[0].LogicalId, 'MyBucket')
        assert.strictEqual(details[0].ValidationName, 'Private::Guard::S3')
        assert.ok(details[0].Message.includes('PRE_PROVISION'))
        assert.ok(details[0].Message.includes('blocks the change set'))
    })

    it('maps a WARN-mode hook to an INFO detail', () => {
        const details = changeSetHooksToValidationDetails([{ typeName: 'Private::Guard::Tags', failureMode: 'WARN' }])
        assert.strictEqual(details[0].Severity, 'INFO')
        assert.ok(details[0].Message.includes('warns on failure'))
    })
})
