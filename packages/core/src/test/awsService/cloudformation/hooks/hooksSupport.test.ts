/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import { serverSupportsHooks } from '../../../../awsService/cloudformation/hooks/hooksSupport'

describe('serverSupportsHooks', () => {
    for (const version of ['1.16.0', '1.16.0-beta', '1.16.2', '1.17.0', '2.0.0']) {
        it(`supports server ${version}`, () => {
            assert.strictEqual(serverSupportsHooks(version), true)
        })
    }

    for (const version of ['1.15.0', '1.15.0-beta', '1.14.0', '1.12.0', '0.9.0']) {
        it(`does not support server ${version}`, () => {
            assert.strictEqual(serverSupportsHooks(version), false)
        })
    }

    it('does not support a server that reports no version', () => {
        assert.strictEqual(serverSupportsHooks(undefined), false)
        assert.strictEqual(serverSupportsHooks(''), false)
        assert.strictEqual(serverSupportsHooks('not-a-version'), false)
    })
})
