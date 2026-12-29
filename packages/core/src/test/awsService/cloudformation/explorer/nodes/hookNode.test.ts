/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as sinon from 'sinon'
import { MarkdownString, TreeItemCollapsibleState } from 'vscode'
import { HookNode } from '../../../../../awsService/cloudformation/explorer/nodes/hookNode'
import {
    FailureModeNode,
    HookControlNode,
    HookDetailNode,
    HookInvocationStatusNode,
    HookLambdaNode,
    HookRuleNode,
    HookStackFiltersNode,
} from '../../../../../awsService/cloudformation/explorer/nodes/hookRuleNode'
import { AWSTreeNodeBase } from '../../../../../shared/treeview/nodes/awsTreeNodeBase'

const typeName = 'Private::Guard::S3Check'
const typeArn = 'arn:aws:cloudformation:us-east-1:123456789012:type/hook/Private-Guard-S3Check'

function configuration(hookConfiguration: Record<string, unknown> | undefined): string {
    return JSON.stringify({ CloudFormationConfiguration: { HookConfiguration: hookConfiguration } })
}

function summarize(nodes: AWSTreeNodeBase[]): [string, unknown][] {
    return nodes.map((node) => [node.label as string, node.description])
}

describe('HookNode', function () {
    let sandbox: sinon.SinonSandbox
    let mockHooksManager: any

    beforeEach(function () {
        sandbox = sinon.createSandbox()
        mockHooksManager = { getCachedConfiguration: sandbox.stub() }
    })

    afterEach(function () {
        sandbox.restore()
    })

    function createNode(description?: string): HookNode {
        return new HookNode({ typeName, typeArn, description }, mockHooksManager)
    }

    async function childrenFor(hookConfiguration: Record<string, unknown> | undefined): Promise<AWSTreeNodeBase[]> {
        mockHooksManager.getCachedConfiguration.resolves(configuration(hookConfiguration))
        return createNode().getChildren()
    }

    describe('constructor', function () {
        it('should use the type name as a collapsed label', function () {
            const node = createNode()

            assert.strictEqual(node.label, typeName)
            assert.strictEqual(node.collapsibleState, TreeItemCollapsibleState.Collapsed)
            assert.strictEqual(node.contextValue, 'hookNode')
        })

        it('should show the description and ARN in the tooltip', function () {
            const tooltip = createNode('EncryptionCheck').tooltip as MarkdownString

            assert.ok(tooltip.value.includes(`**${typeName}**`))
            assert.ok(tooltip.value.includes('EncryptionCheck'))
            assert.ok(tooltip.value.includes(typeArn))
        })

        it('should say when a hook has no description', function () {
            const tooltip = createNode().tooltip as MarkdownString

            assert.ok(tooltip.value.includes('_No description_'))
        })
    })

    describe('getChildren', function () {
        it('should read the configuration of its own hook', async function () {
            await childrenFor({ HookInvocationStatus: 'ENABLED' })

            assert.ok(mockHooksManager.getCachedConfiguration.calledOnceWithExactly(typeName))
        })

        it('should show a status row when the configuration cannot be read', async function () {
            mockHooksManager.getCachedConfiguration.rejects(new Error('AccessDenied'))

            const children = await createNode().getChildren()

            assert.deepStrictEqual(summarize(children), [['Status', 'Could not load configuration']])
        })

        it('should show a status row when the configuration is not JSON', async function () {
            mockHooksManager.getCachedConfiguration.resolves('not json')

            const children = await createNode().getChildren()

            assert.deepStrictEqual(summarize(children), [['Status', 'Could not load configuration']])
        })

        it('should show Not configured when there is no hook configuration', async function () {
            assert.deepStrictEqual(summarize(await childrenFor(undefined)), [['Status', 'Not configured']])
        })

        it('should show Not configured for an empty hook configuration', async function () {
            assert.deepStrictEqual(summarize(await childrenFor({})), [['Status', 'Not configured']])
        })

        it('should show Not configured when no field is recognized', async function () {
            assert.deepStrictEqual(summarize(await childrenFor({ Unknown: 'value' })), [['Status', 'Not configured']])
        })

        it('should list every configured field in order', async function () {
            const children = await childrenFor({
                HookInvocationStatus: 'ENABLED',
                FailureMode: 'FAIL',
                TargetOperations: ['RESOURCE', 'STACK'],
                TargetFilters: { Actions: ['CREATE', 'UPDATE'], TargetNames: ['AWS::S3::Bucket'] },
                StackFilters: { FilteringCriteria: 'ALL', StackNames: { Include: ['prod-stack'] } },
                Properties: { ruleLocation: 's3://rules-bucket/s3.guard' },
            })

            assert.deepStrictEqual(summarize(children), [
                ['Rule', 's3://rules-bucket/s3.guard'],
                ['HookInvocationStatus', 'ENABLED'],
                ['FailureMode', 'FAIL'],
                ['TargetOperations', 'RESOURCE, STACK'],
                ['Actions', 'CREATE, UPDATE'],
                ['TargetNames', 'AWS::S3::Bucket'],
                ['StackFilters', 'ALL'],
            ])
            assert.ok(children[0] instanceof HookRuleNode)
            assert.ok(children[1] instanceof HookInvocationStatusNode)
            assert.ok(children[2] instanceof FailureModeNode)
            assert.ok(children[3] instanceof HookDetailNode)
            assert.ok(children[6] instanceof HookStackFiltersNode)
        })

        it('should pass the type name to the invocation status and failure mode rows', async function () {
            const children = await childrenFor({ HookInvocationStatus: 'DISABLED', FailureMode: 'WARN' })

            assert.strictEqual((children[0] as HookInvocationStatusNode).typeName, typeName)
            assert.strictEqual((children[1] as FailureModeNode).typeName, typeName)
        })

        it('should skip empty target filters', async function () {
            const children = await childrenFor({
                HookInvocationStatus: 'ENABLED',
                TargetFilters: { Actions: [], TargetNames: [] },
            })

            assert.deepStrictEqual(summarize(children), [['HookInvocationStatus', 'ENABLED']])
        })

        it('should skip fields with the wrong type', async function () {
            const children = await childrenFor({
                HookInvocationStatus: 1,
                FailureMode: true,
                TargetOperations: 'RESOURCE',
                StackFilters: 'ALL',
            })

            assert.deepStrictEqual(summarize(children), [['Status', 'Not configured']])
        })

        describe('rule location', function () {
            it('should read a rule location object', async function () {
                const children = await childrenFor({
                    Properties: { ruleLocation: { uri: 's3://rules-bucket/s3.guard', versionId: 'v1' } },
                })

                assert.strictEqual((children[0] as HookRuleNode).ruleUri, 's3://rules-bucket/s3.guard')
            })

            it('should ignore a rule location object without a uri', async function () {
                const children = await childrenFor({ Properties: { ruleLocation: { versionId: 'v1' } } })

                assert.deepStrictEqual(summarize(children), [['Status', 'Not configured']])
            })
        })

        describe('controls', function () {
            it('should split a comma-separated control list', async function () {
                const children = await childrenFor({ Properties: { ControlsToApply: 'CT.S3.PR.1, CT.S3.PR.2,,' } })

                assert.deepStrictEqual(
                    children.map((node) => (node as HookControlNode).controlId),
                    ['CT.S3.PR.1', 'CT.S3.PR.2']
                )
            })

            it('should keep only the strings in a control array', async function () {
                const children = await childrenFor({ Properties: { ControlsToApply: ['CT.S3.PR.1', 2, false] } })

                assert.deepStrictEqual(
                    children.map((node) => (node as HookControlNode).controlId),
                    ['CT.S3.PR.1']
                )
            })
        })

        describe('Lambda function', function () {
            async function lambdaNode(lambdaFunction: unknown): Promise<HookLambdaNode | undefined> {
                const children = await childrenFor({ Properties: { LambdaFunction: lambdaFunction } })
                return children.find((node): node is HookLambdaNode => node instanceof HookLambdaNode)
            }

            it('should show the function name from an ARN', async function () {
                const arn = 'arn:aws:lambda:us-east-1:123456789012:function:check-buckets'
                const node = await lambdaNode(arn)

                assert.strictEqual(node?.description, 'check-buckets')
                assert.strictEqual(node?.functionArn, arn)
            })

            it('should drop the qualifier from a qualified ARN', async function () {
                const node = await lambdaNode('arn:aws:lambda:us-east-1:123456789012:function:check-buckets:prod')

                assert.strictEqual(node?.description, 'check-buckets')
            })

            it('should show a bare function name as is', async function () {
                const node = await lambdaNode('check-buckets')

                assert.strictEqual(node?.description, 'check-buckets')
            })

            it('should ignore an empty or non-string function', async function () {
                assert.strictEqual(await lambdaNode(''), undefined)
                assert.strictEqual(await lambdaNode(42), undefined)
            })
        })
    })
})
