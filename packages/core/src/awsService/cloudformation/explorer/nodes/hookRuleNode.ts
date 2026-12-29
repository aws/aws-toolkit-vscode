/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { ThemeIcon, TreeItemCollapsibleState } from 'vscode'
import { AWSTreeNodeBase } from '../../../../shared/treeview/nodes/awsTreeNodeBase'

export class HookRuleNode extends AWSTreeNodeBase {
    public constructor(public readonly ruleUri: string) {
        super('Rule', TreeItemCollapsibleState.None)
        this.description = ruleUri
        this.contextValue = 'hookRuleNode'
        this.iconPath = new ThemeIcon('file-code')
        this.tooltip = ruleUri
    }
}

export class HookDetailNode extends AWSTreeNodeBase {
    public constructor(label: string, value: string) {
        super(label, TreeItemCollapsibleState.None)
        this.description = value
        this.contextValue = 'hookDetail'
    }
}

export class HookStackFiltersNode extends AWSTreeNodeBase {
    private readonly children: HookDetailNode[]

    public constructor(stackFilters: Record<string, unknown>) {
        super('StackFilters', TreeItemCollapsibleState.Collapsed)
        this.contextValue = 'hookDetail'
        const criteria = stackFilters.FilteringCriteria
        this.description = typeof criteria === 'string' ? criteria : undefined

        this.children = []
        for (const [key, label] of [
            ['StackNames', 'Stack names'],
            ['StackRoles', 'Stack roles'],
        ] as const) {
            const group = stackFilters[key] as Record<string, unknown> | undefined
            for (const direction of ['Include', 'Exclude'] as const) {
                const values = group?.[direction]
                if (Array.isArray(values) && values.length > 0) {
                    this.children.push(new HookDetailNode(`${label} (${direction})`, values.join(', ')))
                }
            }
        }
    }

    public override async getChildren(): Promise<AWSTreeNodeBase[]> {
        return this.children
    }
}

export class HookControlNode extends AWSTreeNodeBase {
    public constructor(public readonly controlId: string) {
        super('Control', TreeItemCollapsibleState.None)
        this.description = controlId
        this.contextValue = 'hookControl'
        this.iconPath = new ThemeIcon('shield')
        this.tooltip = controlId
    }
}

export class HookLambdaNode extends AWSTreeNodeBase {
    public constructor(
        public readonly functionArn: string,
        functionName: string
    ) {
        super('Lambda', TreeItemCollapsibleState.None)
        this.description = functionName
        this.contextValue = 'hookLambda'
        this.iconPath = new ThemeIcon('zap')
        this.tooltip = functionArn
    }
}

export class HookInvocationStatusNode extends AWSTreeNodeBase {
    public constructor(
        public readonly typeName: string,
        public readonly status: string
    ) {
        super('HookInvocationStatus', TreeItemCollapsibleState.None)
        this.description = status
        this.contextValue = 'hookInvocationStatus'
    }
}

export class FailureModeNode extends AWSTreeNodeBase {
    public constructor(
        public readonly typeName: string,
        public readonly failureMode: string
    ) {
        super('FailureMode', TreeItemCollapsibleState.None)
        this.description = failureMode
        this.contextValue = 'hookFailureMode'
    }
}
