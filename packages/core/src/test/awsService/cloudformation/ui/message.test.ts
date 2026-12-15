/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as sinon from 'sinon'
import {
    showDeploymentFailure,
    showDeploymentSuccess,
    showValidationFailure,
} from '../../../../awsService/cloudformation/ui/message'
import { getTestWindow } from '../../../shared/vscode/window'

describe('Message', function () {
    let sandbox: sinon.SinonSandbox

    beforeEach(function () {
        sandbox = sinon.createSandbox()
    })

    afterEach(function () {
        sandbox.restore()
    })

    describe('message display', function () {
        it('should display messages correctly', function () {
            // Basic test structure - implementation depends on actual Message module
            assert.ok(true, 'Message test placeholder')
        })
    })
})

describe('showDeploymentFailure with hook failures', function () {
    it('names only hooks that are not in WARN mode as blocking', function () {
        showDeploymentFailure('hooks-manual-stack', 'Hook failed', [
            { typeName: 'Private::Guard::ManualWarn', failureMode: 'WARN' },
            { typeName: 'Private::Guard::ManualFail', failureMode: 'FAIL' },
        ])

        const message = getTestWindow().getFirstMessage()
        message.assertError(
            "Deployment of stack 'hooks-manual-stack' was blocked by hook(s): Private::Guard::ManualFail. Hook failed"
        )
        assert.ok(message.printDebug().includes('items: View Hooks'))
    })

    it('treats a hook failure with no failure mode as blocking', function () {
        showDeploymentFailure('s', 'UNKNOWN', [{ typeName: 'Private::Guard::NoMode' }])

        getTestWindow()
            .getFirstMessage()
            .assertError("Deployment of stack 's' was blocked by hook(s): Private::Guard::NoMode.")
    })

    it('lists each blocking hook once', function () {
        showDeploymentFailure('s', '', [
            { typeName: 'Private::Guard::ManualFail', failureMode: 'FAIL', logicalResourceId: 'A' },
            { typeName: 'Private::Guard::ManualFail', failureMode: 'FAIL', logicalResourceId: 'B' },
        ])

        getTestWindow()
            .getFirstMessage()
            .assertError("Deployment of stack 's' was blocked by hook(s): Private::Guard::ManualFail.")
    })

    it('falls back to the plain failure message when every failed hook is in WARN mode', function () {
        showDeploymentFailure('s', 'Resource creation failed', [
            { typeName: 'Private::Guard::ManualWarn', failureMode: 'WARN' },
        ])

        const message = getTestWindow().getFirstMessage()
        message.assertError("Deployment failed for stack 's' with reason: Resource creation failed")
        assert.ok(message.printDebug().includes('[no items]'))
    })

    it('falls back to the plain failure message when there are no hook failures', function () {
        showDeploymentFailure('s', 'Resource creation failed')

        getTestWindow()
            .getFirstMessage()
            .assertError("Deployment failed for stack 's' with reason: Resource creation failed")
    })
})

describe('showValidationFailure with hook failures', function () {
    it('names only hooks that are not in WARN mode as blocking', function () {
        showValidationFailure('s', '', [
            { typeName: 'Private::Guard::ManualWarn', failureMode: 'WARN' },
            { typeName: 'Private::Guard::ManualFail', failureMode: 'FAIL' },
        ])

        getTestWindow()
            .getFirstMessage()
            .assertError("Validation of stack 's' was blocked by hook(s): Private::Guard::ManualFail.")
    })
})

describe('showDeploymentSuccess with hook failures', function () {
    it('shows a plain success message when there are no hook failures', function () {
        showDeploymentSuccess('s')

        getTestWindow().getFirstMessage().assertInfo("Deployment completed successfully for stack 's'")
    })

    it('warns with the names of WARN-mode hooks that failed', function () {
        showDeploymentSuccess('s', [
            { typeName: 'Private::Guard::ManualWarn', failureMode: 'WARN', logicalResourceId: 'A' },
            { typeName: 'Private::Guard::ManualWarn', failureMode: 'WARN', logicalResourceId: 'B' },
            { typeName: 'Private::Guard::OtherWarn', failureMode: 'WARN' },
        ])

        const message = getTestWindow().getFirstMessage()
        message.assertWarn(
            "Deployment completed for stack 's' with warnings from hook(s): Private::Guard::ManualWarn, Private::Guard::OtherWarn."
        )
        assert.ok(message.printDebug().includes('items: View Stack Events'))
    })

    it('ignores hook failures that are not in WARN mode', function () {
        showDeploymentSuccess('s', [{ typeName: 'Private::Guard::NoMode' }])

        getTestWindow().getFirstMessage().assertInfo("Deployment completed successfully for stack 's'")
    })
})
