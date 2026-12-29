/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import { ThemeIcon, TreeItemCollapsibleState } from 'vscode'
import {
    FailureModeNode,
    HookControlNode,
    HookDetailNode,
    HookInvocationStatusNode,
    HookLambdaNode,
    HookRuleNode,
    HookStackFiltersNode,
} from '../../../../../awsService/cloudformation/explorer/nodes/hookRuleNode'

describe('hook detail nodes', function () {
    describe('HookRuleNode', function () {
        it('should show the rule location', function () {
            const node = new HookRuleNode('s3://rules-bucket/s3.guard')

            assert.strictEqual(node.label, 'Rule')
            assert.strictEqual(node.description, 's3://rules-bucket/s3.guard')
            assert.strictEqual(node.tooltip, 's3://rules-bucket/s3.guard')
            assert.strictEqual(node.contextValue, 'hookRuleNode')
            assert.strictEqual(node.collapsibleState, TreeItemCollapsibleState.None)
            assert.strictEqual((node.iconPath as ThemeIcon).id, 'file-code')
        })
    })

    describe('HookDetailNode', function () {
        it('should show a label and value', function () {
            const node = new HookDetailNode('Actions', 'CREATE, UPDATE')

            assert.strictEqual(node.label, 'Actions')
            assert.strictEqual(node.description, 'CREATE, UPDATE')
            assert.strictEqual(node.contextValue, 'hookDetail')
            assert.strictEqual(node.collapsibleState, TreeItemCollapsibleState.None)
        })
    })

    describe('HookControlNode', function () {
        it('should show the control ID', function () {
            const node = new HookControlNode('CT.S3.PR.1')

            assert.strictEqual(node.label, 'Control')
            assert.strictEqual(node.description, 'CT.S3.PR.1')
            assert.strictEqual(node.tooltip, 'CT.S3.PR.1')
            assert.strictEqual(node.contextValue, 'hookControl')
            assert.strictEqual((node.iconPath as ThemeIcon).id, 'shield')
        })
    })

    describe('HookLambdaNode', function () {
        it('should show the function name with the ARN in the tooltip', function () {
            const arn = 'arn:aws:lambda:us-east-1:123456789012:function:check-buckets'
            const node = new HookLambdaNode(arn, 'check-buckets')

            assert.strictEqual(node.label, 'Lambda')
            assert.strictEqual(node.description, 'check-buckets')
            assert.strictEqual(node.tooltip, arn)
            assert.strictEqual(node.functionArn, arn)
            assert.strictEqual(node.contextValue, 'hookLambda')
            assert.strictEqual((node.iconPath as ThemeIcon).id, 'zap')
        })
    })

    describe('HookInvocationStatusNode', function () {
        it('should show the status', function () {
            const node = new HookInvocationStatusNode('Private::Guard::S3Check', 'ENABLED')

            assert.strictEqual(node.label, 'HookInvocationStatus')
            assert.strictEqual(node.description, 'ENABLED')
            assert.strictEqual(node.typeName, 'Private::Guard::S3Check')
            assert.strictEqual(node.contextValue, 'hookInvocationStatus')
        })
    })

    describe('FailureModeNode', function () {
        it('should show the failure mode', function () {
            const node = new FailureModeNode('Private::Guard::S3Check', 'WARN')

            assert.strictEqual(node.label, 'FailureMode')
            assert.strictEqual(node.description, 'WARN')
            assert.strictEqual(node.typeName, 'Private::Guard::S3Check')
            assert.strictEqual(node.contextValue, 'hookFailureMode')
        })
    })

    describe('HookStackFiltersNode', function () {
        it('should show the filtering criteria and list each filter', async function () {
            const node = new HookStackFiltersNode({
                FilteringCriteria: 'ANY',
                StackNames: { Include: ['prod-stack', 'beta-stack'], Exclude: ['scratch-stack'] },
                StackRoles: { Include: ['arn:aws:iam::123456789012:role/deployer'] },
            })

            const children = await node.getChildren()

            assert.strictEqual(node.label, 'StackFilters')
            assert.strictEqual(node.description, 'ANY')
            assert.strictEqual(node.contextValue, 'hookDetail')
            assert.strictEqual(node.collapsibleState, TreeItemCollapsibleState.Collapsed)
            assert.deepStrictEqual(
                children.map((child) => [child.label, child.description]),
                [
                    ['Stack names (Include)', 'prod-stack, beta-stack'],
                    ['Stack names (Exclude)', 'scratch-stack'],
                    ['Stack roles (Include)', 'arn:aws:iam::123456789012:role/deployer'],
                ]
            )
        })

        it('should skip empty and missing filters', async function () {
            const node = new HookStackFiltersNode({
                StackNames: { Include: [], Exclude: 'prod-stack' },
            })

            assert.deepStrictEqual(await node.getChildren(), [])
            assert.strictEqual(node.description, undefined)
        })

        it('should ignore filtering criteria that is not a string', function () {
            const node = new HookStackFiltersNode({ FilteringCriteria: 1 })

            assert.strictEqual(node.description, undefined)
        })
    })
})
