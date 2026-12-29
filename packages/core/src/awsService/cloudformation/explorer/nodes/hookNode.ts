/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MarkdownString, TreeItemCollapsibleState } from 'vscode'
import { AWSTreeNodeBase } from '../../../../shared/treeview/nodes/awsTreeNodeBase'
import { HooksManager } from '../../hooks/hooksManager'
import { HookSummary } from '../../hooks/hooksRequestTypes'
import {
    HookRuleNode,
    HookDetailNode,
    HookInvocationStatusNode,
    FailureModeNode,
    HookControlNode,
    HookLambdaNode,
    HookStackFiltersNode,
} from './hookRuleNode'
import { getLogger } from '../../../../shared/logger/logger'

export class HookNode extends AWSTreeNodeBase {
    public constructor(
        public readonly hook: HookSummary,
        private readonly hooksManager: HooksManager
    ) {
        super(hook.typeName, TreeItemCollapsibleState.Collapsed)
        this.contextValue = 'hookNode'
        const md = new MarkdownString(undefined, true)
        md.appendMarkdown(`**${hook.typeName}**\n\n`)
        if (hook.description) {
            md.appendText(hook.description)
            md.appendMarkdown('\n\n')
        } else {
            md.appendMarkdown('_No description_\n\n')
        }
        md.appendMarkdown(`ARN: \`${hook.typeArn}\``)
        this.tooltip = md
    }

    public override async getChildren(): Promise<AWSTreeNodeBase[]> {
        let hookConfiguration: Record<string, unknown> | undefined
        try {
            const raw = await this.hooksManager.getCachedConfiguration(this.hook.typeName)
            const parsed = JSON.parse(raw) as Record<string, unknown>
            const wrapper = parsed.CloudFormationConfiguration as Record<string, unknown> | undefined
            hookConfiguration = wrapper?.HookConfiguration as Record<string, unknown> | undefined
        } catch (error) {
            getLogger().warn('Could not load the configuration of hook %s: %O', this.hook.typeName, error)
            return [new HookDetailNode('Status', 'Could not load configuration')]
        }

        if (!hookConfiguration || Object.keys(hookConfiguration).length === 0) {
            return [new HookDetailNode('Status', 'Not configured')]
        }

        const nodes: AWSTreeNodeBase[] = []

        const ruleUri = this.extractRuleUri(hookConfiguration)
        if (ruleUri) {
            nodes.push(new HookRuleNode(ruleUri))
        }

        for (const controlId of this.extractControls(hookConfiguration)) {
            nodes.push(new HookControlNode(controlId))
        }

        const lambda = this.extractLambda(hookConfiguration)
        if (lambda) {
            nodes.push(new HookLambdaNode(lambda.arn, lambda.name))
        }

        const invocationStatus = hookConfiguration.HookInvocationStatus
        if (typeof invocationStatus === 'string') {
            nodes.push(new HookInvocationStatusNode(this.hook.typeName, invocationStatus))
        }

        const failureMode = hookConfiguration.FailureMode
        if (typeof failureMode === 'string') {
            nodes.push(new FailureModeNode(this.hook.typeName, failureMode))
        }

        const targetOperations = hookConfiguration.TargetOperations
        if (Array.isArray(targetOperations)) {
            nodes.push(new HookDetailNode('TargetOperations', targetOperations.join(', ')))
        }

        const targetFilters = hookConfiguration.TargetFilters as Record<string, unknown> | undefined
        const actions = targetFilters?.Actions
        if (Array.isArray(actions) && actions.length > 0) {
            nodes.push(new HookDetailNode('Actions', actions.join(', ')))
        }

        const targetNames = targetFilters?.TargetNames
        if (Array.isArray(targetNames) && targetNames.length > 0) {
            nodes.push(new HookDetailNode('TargetNames', targetNames.join(', ')))
        }

        const stackFilters = hookConfiguration.StackFilters
        if (stackFilters && typeof stackFilters === 'object') {
            nodes.push(new HookStackFiltersNode(stackFilters as Record<string, unknown>))
        }

        return nodes.length > 0 ? nodes : [new HookDetailNode('Status', 'Not configured')]
    }

    private extractRuleUri(hookConfiguration: Record<string, unknown>): string | undefined {
        const properties = hookConfiguration.Properties as Record<string, unknown> | undefined
        const ruleLocation = properties?.ruleLocation
        if (typeof ruleLocation === 'string') {
            return ruleLocation
        }
        if (ruleLocation && typeof ruleLocation === 'object') {
            const uri = (ruleLocation as Record<string, unknown>).uri
            if (typeof uri === 'string') {
                return uri
            }
        }
        return undefined
    }

    private extractControls(hookConfiguration: Record<string, unknown>): string[] {
        const properties = hookConfiguration.Properties as Record<string, unknown> | undefined
        const controls = properties?.ControlsToApply
        if (typeof controls === 'string') {
            return controls
                .split(',')
                .map((control) => control.trim())
                .filter((control) => control.length > 0)
        }
        if (Array.isArray(controls)) {
            return controls.filter((control): control is string => typeof control === 'string')
        }
        return []
    }

    private extractLambda(hookConfiguration: Record<string, unknown>): { arn: string; name: string } | undefined {
        const properties = hookConfiguration.Properties as Record<string, unknown> | undefined
        const lambdaFunction = properties?.LambdaFunction
        if (typeof lambdaFunction !== 'string' || lambdaFunction.length === 0) {
            return undefined
        }
        const afterFunction = lambdaFunction.includes(':function:')
            ? lambdaFunction.split(':function:')[1]
            : lambdaFunction
        const name = afterFunction.split(':')[0] || lambdaFunction
        return { arn: lambdaFunction, name }
    }
}
