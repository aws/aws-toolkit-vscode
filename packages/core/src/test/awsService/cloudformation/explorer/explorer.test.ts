/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import * as sinon from 'sinon'
import { CloudFormationExplorer } from '../../../../awsService/cloudformation/explorer/explorer'
import { HooksManager } from '../../../../awsService/cloudformation/hooks/hooksManager'
import { AWSTreeNodeBase } from '../../../../shared/treeview/nodes/awsTreeNodeBase'
import { HooksNode } from '../../../../awsService/cloudformation/explorer/nodes/hooksNode'
import globals from '../../../../shared/extensionGlobals'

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

    function rootExplorer(withHooks: boolean): CloudFormationExplorer {
        sandbox.stub(globals.awsContext, 'getCredentialProfileName').returns('profile:default')
        const root = new CloudFormationExplorer(
            { isLoaded: () => false } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { getSelectedEnvironmentName: () => undefined } as any,
            withHooks ? hooksManager : undefined
        )
        sandbox.stub(root.regionManager, 'getSelectedRegion').returns('us-east-1')
        return root
    }

    it('shows the Hooks node when a hooks manager is provided', async () => {
        const children = await rootExplorer(true).getChildren()

        assert.strictEqual(children.filter((child) => child instanceof HooksNode).length, 1)
    })

    it('hides the Hooks node when no hooks manager is provided', async () => {
        const children = await rootExplorer(false).getChildren()

        assert.strictEqual(children.length, 4)
        assert.strictEqual(children.filter((child) => child instanceof HooksNode).length, 0)
    })
})
