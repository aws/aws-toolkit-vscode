/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import * as sinon from 'sinon'
import { CloudFormationExplorer } from '../../../../awsService/cloudformation/explorer/explorer'
import { HooksManager } from '../../../../awsService/cloudformation/hooks/hooksManager'
import { AWSTreeNodeBase } from '../../../../shared/treeview/nodes/awsTreeNodeBase'

describe('CloudFormationExplorer', () => {
    let sandbox: sinon.SinonSandbox
    let hooksManager: HooksManager
    let invalidate: sinon.SinonStub
    let explorer: CloudFormationExplorer
    let fired: (AWSTreeNodeBase | undefined)[]

    beforeEach(() => {
        sandbox = sinon.createSandbox()
        hooksManager = new HooksManager({ sendRequest: sandbox.stub() } as any)
        invalidate = sandbox.stub(hooksManager, 'invalidateConfigurations')
        explorer = new CloudFormationExplorer(
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            hooksManager
        )
        fired = []
        explorer.onDidChangeTreeData((node) => fired.push(node))
    })

    afterEach(() => {
        sandbox.restore()
    })

    it('invalidates cached hook configurations on a full refresh', () => {
        explorer.refresh()

        assert.strictEqual(invalidate.calledOnce, true)
        assert.deepStrictEqual(fired, [undefined])
    })

    it('keeps cached hook configurations when refreshing a single node', () => {
        const node = {} as AWSTreeNodeBase

        explorer.refresh(node)

        assert.strictEqual(invalidate.called, false)
        assert.deepStrictEqual(fired, [node])
    })

    it('redraws the whole tree without invalidating cached hook configurations', () => {
        explorer.rerender()

        assert.strictEqual(invalidate.called, false)
        assert.deepStrictEqual(fired, [undefined])
    })
})
